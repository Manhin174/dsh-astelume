import { routeHealth } from '../client/api.js';
import { PROVIDER, text } from '../contract.js';
import { PROTOCOLS, preferredProtocol } from '../catalog.js';

const LIMIT = 24; // view-v2 select option limit
const callout = (text, tone = 'info') => ({ type: 'callout', text, tone });
const refresh = { action: 'refresh', label: '刷新目录', icon: 'refresh' };
const same = (a, b) => a?.model === b?.model && a?.group === b?.group && a?.protocol === b?.protocol;
const choice = ({ model, group, protocol }) => ({ model, group, protocol });
const unique = (rows, field) => [...new Set(rows.map(row => row[field]))];

function allowed(status) {
  const enabled = status.config?.config?.enabled_models;
  if (!status.connected || status.errors?.config || status.errors?.catalog || status.errors?.routing ||
    !(enabled === null || Array.isArray(enabled))) return [];
  const whitelist = enabled === null ? null : new Set(enabled);
  return (status.catalog ?? []).filter(row => (!whitelist || whitelist.has(row.model)) &&
    text(row.model) && text(row.group) && Object.hasOwn(PROTOCOLS, row.protocol) &&
    text(row.id, 2048) && Number.isFinite(row.ratio) && row.ratio >= 0)
    .map(row => ({ ...choice(row), id: row.id, ratio: row.ratio, health: routeHealth(status, row.model, row.group) }));
}

function candidates(rows, draft, field) {
  if (field === 'model') return rows;
  return rows.filter(row => row.model === draft.model && (field === 'group' || row.group === draft.group));
}

function page(rows, draft, field) {
  const items = candidates(rows, draft, field);
  const names = unique(items, field);
  const offset = Math.floor(names.indexOf(draft[field]) / LIMIT) * LIMIT;
  const options = names.slice(offset, offset + LIMIT).map(value => {
    if (field !== 'group') return { value, label: value };
    const { ratio, health } = items.find(row => row.group === value);
    return { value, label: `${value} · ${ratio}x${health ? ` · ${health.symbol} ${health.detail}` : ''}` };
  });
  return { options, names, offset };
}

function view(state) {
  const { rows, draft } = state;
  const children = [];
  const tree = { v: 2, type: 'stack', title: 'Astelume 模型与路由', children };
  if (!state.session) children.push(callout('请在对话中打开此面板，以切换当前会话的模型。'));
  else if (state.readError) children.push(callout('无法读取模型目录。', 'bad'));
  else if (!rows) children.push(callout('正在读取模型目录…'));
  else if (!draft) children.push(callout('暂无可用路由，请检查连接、授权和模型白名单。'));
  else {
    for (const [field, label] of [['model', '模型'], ['group', '分组'], ['protocol', '协议']]) {
      const { options, names, offset } = page(rows, draft, field);
      children.push({ type: 'select', label, bind: `data.${field}`, options, onChange: field });
      if (names.length > LIMIT) {
        const items = [];
        if (offset) items.push({ label: `上一页${label}`, action: `${field}-prev` });
        if (offset + LIMIT < names.length) items.push({ label: `下一页${label}`, action: `${field}-next` });
        children.push({ type: 'actions', items });
      }
    }
    const health = rows.find(row => same(row, draft))?.health;
    if (health) children.push({ type: 'text', tone: 'muted',
      text: `${health.symbol} 最近 ${health.samples} 次 · 首字 ${health.ttft === null ? '—' : `${health.ttft} ms`} · 成功率 ${health.success === null ? '—' : `${health.success}%`}` });
    children.push({ type: 'text', tone: 'muted', text: '选项仅供预览，点击切换后应用到当前会话。' });
  }
  if (state.busy) children.push(callout('处理中…'));
  else if (state.error) children.push(callout(state.error, 'bad'));
  else if (state.notice) children.push(callout(state.notice));
  if (state.session) {
    const items = [refresh];
    if (draft && !state.readError) items.unshift({ action: 'apply', label: '切换当前会话', style: 'primary' });
    children.push({ type: 'actions', items });
    if (!state.readError && state.canSetEconomy) {
      children.push({ type: 'text', tone: 'muted', text: `后台辅助任务优先使用授权范围内的低倍率健康分组 · ${state.economy ? '已开启' : '已关闭'}` },
        { type: 'actions', items: [{ action: state.economy ? 'economy-off' : 'economy-on', label: state.economy ? '关闭辅助任务省费' : '开启辅助任务省费' }] });
    }
  }
  return tree;
}

export function modelsPanel(operations, controller) {
  async function remembered(session, rows, model) {
    const options = rows.filter(row => row.model === model);
    try {
      const saved = await operations.sessionRoute({ session, model });
      const match = options.find(row => same(row, saved));
      if (match) return choice(match);
    } catch { /* A removed route is no longer selectable. Only preview a live one. */ }
    return choice(options[0]);
  }
  async function read(state) {
    if (!state.session) return {};
    const status = await operations.status();
    const rows = allowed(status);
    const identity = JSON.stringify([status.base_url, status.auth_mode, status.preferences_write?.connection]);
    const preference = {
      canSetEconomy: Boolean(status.connected && status.preferences_write?.connection &&
        typeof status.advanced?.auxiliary_economy === 'boolean' && typeof operations.advanced === 'function'),
      economy: status.advanced?.auxiliary_economy === true,
    };
    const before = state.identity === identity ? state.draft : null;
    if (before && rows.some(row => same(row, before))) return { rows, ...preference };
    const saved = status.config?.config?.selection;
    const model = (rows.find(row => row.model === saved?.model) ?? rows[0])?.model;
    const draft = model ? await remembered(state.session, rows, model) : null;
    return { rows, draft, identity, ...preference, notice: null };
  }
  async function setEconomy(state, enabled) {
    if (!state.session || state.readError || !state.canSetEconomy || enabled === state.economy) return;
    const status = await operations.status();
    const connection = status.preferences_write?.connection;
    const identity = JSON.stringify([status.base_url, status.auth_mode, connection]);
    if (!state.live() || !status.connected || !connection || state.identity !== identity ||
        status.advanced?.auxiliary_economy !== state.economy) {
      state.error = '连接或辅助任务设置已变化，请刷新目录。';
      return;
    }
    const saved = await operations.advanced({ connection, auxiliary_economy: enabled });
    if (!state.live()) return;
    if (saved.preferences_write?.connection !== connection || saved.advanced?.auxiliary_economy !== enabled) throw new Error('ADVANCED_SAVE_FAILED');
    state.economy = enabled;
  }
  function select(field, delta = 0) {
    return async (state, event) => {
      const { rows, draft } = state;
      if (!draft || state.readError) return;
      const { offset, names, options } = page(rows, draft, field);
      const value = delta ? names[offset + delta * LIMIT] : event?.value?.value;
      if (!value || !delta && !options.some(o => o.value === value)) return;
      if (field === 'model') state.draft = await remembered(state.session, rows, value);
      else if (field === 'group') {
        const protocols = rows.filter(row => row.model === draft.model && row.group === value).map(row => row.protocol);
        const protocol = protocols.includes(draft.protocol) ? draft.protocol : preferredProtocol(draft.model, protocols);
        state.draft = { ...draft, group: value, protocol };
      } else state.draft = { ...draft, protocol: value };
    };
  }
  return {
    initial: () => ({}), view, read,
    snapshot: state => state.draft && !state.readError ? choice(state.draft) : {},
    failure: '无法完成操作，请刷新目录后重试。',
    actions: {
      'economy-off': state => setEconomy(state, false), 'economy-on': state => setEconomy(state, true),
      model: select('model'), group: select('group'), protocol: select('protocol'),
      'model-prev': select('model', -1), 'model-next': select('model', 1),
      'group-prev': select('group', -1), 'group-next': select('group', 1),
      async refresh(state) {
        if (!state.session) return;
        await operations.refresh({}); Object.assign(state, await read(state), { readError: false });
      },
      async apply(state) {
        const { session, draft } = state;
        if (!session || !draft || state.readError) return;
        const host = controller();
        if (!host?.selectModel) { state.error = '当前宿主不支持切换会话模型。'; return; }
        const status = await operations.status();
        const row = allowed(status).find(item => same(item, draft));
        const identity = JSON.stringify([status.base_url, status.auth_mode, status.preferences_write?.connection]);
        if (!row || identity !== state.identity) {
          state.error = '连接或可用路由已变化，请刷新目录后重新选择。';
          state.draft = null; return;
        }
        if (!state.live() || controller() !== host) return;
        const saved = await operations.saveSessionRoute({ session, ...choice(row) });
        if (!same(row, saved)) throw new Error('ROUTE_MISMATCH');
        // A compact catalog exposes bare names, a full one exposes route IDs.
        // The controller must receive exactly the id published by listModels.
        try {
          if (!state.live() || controller() !== host) throw new Error('SESSION_UNAVAILABLE');
          await host.selectModel({ sessionId: session, provider: PROVIDER,
            model: status.compact_catalog === true ? row.model : row.id });
          state.notice = '已切换当前会话。';
        } catch { state.error = '已保存路由偏好，但未确认会话切换。请在对话中核对模型。'; }
      },
    },
  };
}
