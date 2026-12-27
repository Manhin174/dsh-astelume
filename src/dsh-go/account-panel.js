import { BASE_URL, normalizeBaseUrl, safeSiteLink, text } from '../contract.js';
import { formatQuota, lowBalance } from '../client/api.js';

const periods = { day: '24 小时', week: '7 天', month: '30 天' };
const modes = { device: '设备授权', api_key: '本地 API 密钥', env: '环境变量' };
const actions = (...items) => ({ type: 'actions', items });
const refresh = { action: 'refresh', label: '刷新', icon: 'refresh' };
const hint = value => ({ type: 'text', tone: 'muted', text: value });
const count = value => Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString() : '—';
const amount = (value, unit) => Number.isSafeInteger(value) && value >= 0
  ? formatQuota({ amount: value, currency: 'SITE_QUOTA' }, unit).primary : '—';

// Only the short public code and its same-origin approval address may leave
// the host. Never send a raw pending, status, usage, grant or error object.
function approval(pending, base) {
  if (!pending) return null;
  const code = text(pending.user_code, 80) ? pending.user_code : null;
  const address = safeSiteLink(pending.verification_uri_complete, null, base);
  const url = address && new URL(address);
  const safe = code && url && url.pathname === '/dsh/authorize' && url.searchParams.size === 1 &&
    url.searchParams.get('user_code') === code;
  return { code, address: safe ? address : null, expires: pending.expires_at };
}

function project(status, state) {
  const base = normalizeBaseUrl(status.base_url ?? BASE_URL);
  const mode = status.connected && Object.hasOwn(modes, status.auth_mode) ? status.auth_mode : null;
  const identity = JSON.stringify([mode, base, status.grant?.device_id, status.preferences_write?.connection]);
  const same = mode && identity === state.identity;
  const account = status.errors?.account ? null : status.account;
  return {
    base, mode, identity, connected: status.connected, pending: approval(status.pending, base),
    name: text(account?.display_name, 80) ? account.display_name : '—',
    group: text(account?.group, 64) ? account.group : '—',
    low: lowBalance(account, status.advanced?.low_balance_usd),
    balance: amount(account?.balance?.amount, account?.quota_per_unit),
    spent: amount(account?.usage?.spent?.amount, account?.quota_per_unit),
    failed: Boolean(status.failure), readError: false,
    confirmUntil: same ? state.confirmUntil : null, usage: same ? state.usage : null,
  };
}

function usageRows(report, range) {
  const label = `${periods[range]}用量`;
  if (!report?.available || report.range !== range || !report.totals) return [hint(`${label}暂不可用，未估算消费。`)];
  const { totals, models, quota_per_unit: unit } = report;
  const items = [
    { label, value: amount(totals.quota, unit) },
    { label: '请求数', value: count(totals.requests) },
    { label: '输入 / 输出 Token', value: `${count(totals.prompt_tokens)} / ${count(totals.completion_tokens)}` },
  ];
  for (const row of (models ?? []).slice(0, 5)) {
    if (text(row.model)) items.push({ label: row.model,
      value: `${amount(row.quota, unit)} · ${count(row.tokens)} Token · ${count(row.requests)} 次` });
  }
  const nodes = [{ type: 'keyValue', items }];
  if (models?.length > 5) nodes.push(hint(`按站点顺序展示前 5 个模型，共 ${models.length} 个。`));
  return nodes;
}

function view(state) {
  const children = [];
  const tree = { v: 2, type: 'stack', title: 'Astelume 账户', children };
  if (state.readError) {
    children.push(hint('无法读取账户状态。'), actions(refresh)); return tree;
  }
  if (!state.base) {
    children.push(hint('正在读取账户状态…')); return tree;
  }
  children.push(hint(state.base));
  if (state.busy) children.push(hint('处理中…'));
  if (state.error) children.push({ type: 'callout', tone: 'bad', text: state.error });
  if (state.pending) {
    children.push(hint('请核对站点和授权码，确认后连接。'));
    if (state.pending.code) children.push({ type: 'text', text: state.pending.code,
      style: { size: 'display', weight: 'bold', align: 'center' } });
    if (state.pending.address) children.push(actions(
      ...(state.pending.address.startsWith('https:') ? [{ action: 'open', label: '打开授权页', icon: 'external' }] : []),
      { action: 'copy', label: '复制授权链接', icon: 'copy' }));
    else children.push(hint('无法验证授权链接，请取消并重新连接。'));
    children.push(actions({ action: 'cancel', label: '取消授权' }, refresh));
  } else if (!state.connected) {
    if (state.failed) children.push(hint('本次授权未完成，请重新连接。'));
    children.push(actions({ action: 'connect', label: '连接 Astelume', style: 'primary' }, refresh));
  } else {
    children.push({ type: 'row', children: [
      { type: 'metric', label: '可用余额', value: state.balance },
      { type: 'metric', label: '已用额度', value: state.spent },
    ] }, { type: 'keyValue', items: [
      { label: '账户', value: state.name }, { label: '分组', value: state.group },
      { label: '连接方式', value: modes[state.mode] ?? '—' },
    ] }, actions(...Object.entries(periods).map(([action, label]) => ({ action, label: `${label}用量` }))),
    ...(state.usage ?? []));
    if (state.low) children.push(hint('可用余额低于提醒阈值。请留意当前用量。'));
    const device = state.mode === 'device';
    if (state.confirmUntil > Date.now()) {
      children.push(hint(device ? '将撤销服务端设备授权。结果不明时，请先在站点核对设备状态。'
        : '仅清除此宿主保存的密钥，不会在站点撤销密钥。'),
      actions({ action: 'confirm', label: device ? '确认撤销设备' : '确认清除密钥' },
        { action: 'keep', label: '取消' }));
    } else {
      const controls = [refresh];
      if (device || state.mode === 'api_key') controls.push({ action: 'disconnect',
        label: device ? '撤销此设备' : '清除本地密钥' });
      children.push(actions(...controls));
    }
  }
  if (!state.pending) {
    children.push(actions({ action: 'check-update', label: '检查插件更新', icon: 'refresh' }));
    if (state.update) children.push(hint(state.update));
  }
  return tree;
}

export function accountPanel(operations) {
  const read = async state => project(await operations.status(), state);
  function link(state, open) {
    const p = state.pending;
    if (state.readError || !p?.address || p.expires <= Date.now()) return [];
    if (open) return p.address.startsWith('https:') ? [{ type: 'link', url: p.address }] : [];
    return [{ type: 'copy', text: p.address }, { type: 'toast', text: '已复制授权链接' }];
  }
  return {
    initial: () => ({}), read, view,
    failure: '操作未完成，请刷新状态。撤销结果不明时，请先在站点核对。',
    snapshot: state => ({ phase: state.pending ? 'pending' : state.connected ? 'connected' : 'idle' }),
    actions: {
      async 'check-update'(state) {
        if (state.pending || state.readError) return;
        state.update = null;
        const info = await operations.updateCheck();
        const isVersion = value => typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value);
        if (!isVersion(info?.current) || !isVersion(info.version) || typeof info.available !== 'boolean') throw new Error('INVALID_RELEASE');
        if (!state.live()) return;
        state.update = info.available ? `当前 v${info.current}，可升级至 v${info.version}。请在 DSH 设置中核对 SHA-256 和安装命令。`
          : `当前 v${info.current}，暂无更新。`;
      },
      async connect(state) {
        if (!state.base || state.pending || state.connected || state.readError) return;
        Object.assign(state, project(await operations.start({ openBrowser: false }), state));
      },
      copy: state => link(state, false), open: state => link(state, true),
      async cancel(state) {
        if (!state.pending) return;
        await operations.cancel(); Object.assign(state, await read(state));
      },
      async refresh(state) {
        await operations.refresh({}); Object.assign(state, await read(state), { usage: null, confirmUntil: null });
      },
      disconnect(state) {
        if (!state.readError && ['device', 'api_key'].includes(state.mode)) state.confirmUntil = Date.now() + 30_000;
      },
      keep(state) { state.confirmUntil = null; },
      async confirm(state) {
        if (state.readError || !(state.confirmUntil > Date.now())) return;
        state.confirmUntil = null;
        const current = await read(state);
        if (!state.live() || current.identity !== state.identity) { Object.assign(state, current); return; }
        if (current.mode === 'device') await operations.forget();
        else if (current.mode === 'api_key') await operations.clearApiKey();
        Object.assign(state, await read(state));
      },
      ...Object.fromEntries(Object.keys(periods).map(range => [range, async state => {
        if (!state.mode || state.readError) return;
        state.usage = null;
        const report = await operations.usage({ range });
        const current = await read(state);
        if (current.identity === state.identity) current.usage = usageRows(report, range);
        Object.assign(state, current);
      }])),
    },
  };
}
