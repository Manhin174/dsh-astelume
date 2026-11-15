window.__ModuleLoader__.load({
  id: 'dsh-astelume',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'dsh-astelume';
    const PREFIX = '/astelume-plugin';
    const dictionaries = {
      en: {
        invitations: 'Open invitation plan',
        routingFields: 'Routing supports ordered groups, automatic failover, future-model snapshots and per-model multiplier ceilings. Omitted options retain native legacy behavior.',
        legacyReset: 'A reset restores native key routing while retaining the version for conflict protection.',
        title: 'Astelume', summary: 'Device authorization, account status and text model preferences', loading: 'Loading…', connected: 'Connected', disconnected: 'Not connected', refresh: 'Refresh from server', connect: 'Connect with device authorization', authorize: 'Open authorization page', cancel: 'Cancel authorization', pending: 'Compare this code with the Astelume page before approving:', expires: 'Expires', pendingNote: 'Only the user code is shown. Device codes, PKCE verifier, nonce and API credential stay on the Host.', revoke: 'Revoke this device', revokeConfirm: 'Confirm server revocation', revokeNote: 'The server is revoked first. A failed or unknown response keeps the local credential; verify the device in the Astelume website before trying again.', cancelConfirm: 'Keep device', account: 'Account', balance: 'Balance (native quota)', spent: 'Device usage', tokens: 'Tokens', period: 'Period', unknown: 'Unavailable', recharge: 'Open recharge page', site: 'Open Astelume', reward: '5% referral site-credit is not a 5% price discount. Device authorization does not establish reward eligibility.', models: 'Models and preferences', all: 'All authenticated catalog models', whitelist: 'Choose an explicit model whitelist', none: 'No models enabled', modelFilter: 'Filter models', route: 'Preferred model / group / protocol', noSelection: 'No preferred selection', reasoning: 'Reasoning effort', defaultReasoning: 'Provider default', save: 'Save preferences', reset: 'Discard draft', saved: 'Preferences saved', draft: 'Unsaved draft', version: 'Version', selectionNote: 'Saving preferences does not switch the active DSH session or grant permissions. Choose Astelume in DSH’s model selector to use a listed route.', catalogNote: 'Authenticated catalog only. Endpoint declarations do not prove paid supplier interoperability. Every stream explicitly narrows X-Astelume-Group.', noRoutes: 'No admitted text routes. Refresh and check the server-side token policy; no public pricing fallback is used.', routing: 'Routing policy', legacy: 'Legacy routing (no stored policy)', policyNote: 'Routing edits require the website owner session. This device can validate a proposal, not apply it or expand permissions.', proposal: 'Routing proposal JSON', validateProposal: 'Validate owner proposal', proposalReady: 'Proposal validated, not applied. Use the owner endpoint on the Astelume website.', media: 'Image and media generation unavailable', mediaNote: 'No verified capability contract. Image/file input and image/media generation remain gated.', problems: 'Some server reads failed. No stale route is used for streaming.', failure: 'Operation failed', pollFailure: 'Device authorization stopped', requestFailed: 'Request failed', busy: 'Working…', localStatus: 'Refresh local status', model: 'Model', group: 'Group', protocol: 'Protocol', ratio: 'Group ratio', evidence: 'Protocol evidence', updated: 'Last checked', ready: 'Ready', code: 'Error code', error_VERSION_CONFLICT: 'Preferences changed elsewhere. Refresh, preserve your draft, then review before saving.', error_NETWORK_UNAVAILABLE: 'Network outcome is unknown. No write was automatically retried.', error_REVOKE_NOT_CONFIRMED: 'Revocation was not confirmed. The local credential is retained.', error_AUTH_REQUIRED: 'The device grant was rejected. Check the device on the Astelume website.', error_BACKEND_NOT_DEPLOYED: 'This server endpoint is unavailable. Local implementation is not deployment evidence.', error_HOST_ACCESS_DENIED: 'The DSH browser session could not authorize this action.', error_OTHER: 'The operation did not complete. Review the error code; credentials are never displayed.',
      },
      zh: {
        invitations: '打开邀请计划',
        routingFields: '路由支持有序分组、故障转移、未来模型快照和逐模型倍率上限。省略选项保留原生旧版行为。',
        legacyReset: '重置将恢复原生密钥路由，同时保留版本以防止并发覆盖。',
        title: 'Astelume 星光', summary: '设备授权、账户状态与文本模型偏好', loading: '加载中…', connected: '已连接', disconnected: '未连接', refresh: '从服务端刷新', connect: '使用设备授权连接', authorize: '打开授权页面', cancel: '取消授权', pending: '批准前请核对 Astelume 页面上的代码：', expires: '过期时间', pendingNote: '仅显示用户代码。设备代码、PKCE 校验值、随机数与 API 凭据仅保留在 Host。', revoke: '撤销此设备', revokeConfirm: '确认服务端撤销', revokeNote: '先撤销服务端设备。失败或结果未知时保留本地凭据；再次操作前请在 Astelume 网站核对设备状态。', cancelConfirm: '保留设备', account: '账户', balance: '余额（原生额度）', spent: '设备用量', tokens: 'Token 数', period: '统计周期', unknown: '不可用', recharge: '打开充值页面', site: '打开 Astelume', reward: '5% 邀请站内奖励不等于价格优惠 5%。设备授权不证明奖励资格。', models: '模型与偏好', all: '所有已授权目录模型', whitelist: '选择明确的模型白名单', none: '未启用任何模型', modelFilter: '筛选模型', route: '偏好模型 / 分组 / 协议', noSelection: '无偏好选择', reasoning: '推理强度', defaultReasoning: '供应商默认', save: '保存偏好', reset: '放弃草稿', saved: '偏好已保存', draft: '有未保存草稿', version: '版本', selectionNote: '保存偏好不会切换当前 DSH 会话或授予权限。请在 DSH 模型选择器选择 Astelume 的已列出路由。', catalogNote: '仅使用认证目录。端点声明不代表付费供应商互通已验证。每次流式请求均明确限定 X-Astelume-Group。', noRoutes: '没有准入的文本路由。请刷新并核对服务端令牌策略；不会回退到公开价格目录。', routing: '路由策略', legacy: '传统路由（未保存策略）', policyNote: '修改路由需要网站所有者会话。本设备只能校验建议，不能应用或扩大权限。', proposal: '路由建议 JSON', validateProposal: '校验所有者建议', proposalReady: '建议已校验但未应用。请在 Astelume 网站使用所有者端点。', media: '图片与媒体生成不可用', mediaNote: '尚无已验证能力契约。图片 / 文件输入及图片 / 媒体生成保持关闭。', problems: '部分服务端读取失败。流式请求不会使用过期路由。', failure: '操作失败', pollFailure: '设备授权已停止', requestFailed: '请求失败', busy: '处理中…', localStatus: '刷新本地状态', model: '模型', group: '分组', protocol: '协议', ratio: '分组倍率', evidence: '协议证据', updated: '最后检查时间', ready: '就绪', code: '错误代码', error_VERSION_CONFLICT: '偏好已被其他页面修改。请刷新、保留草稿并核对后再保存。', error_NETWORK_UNAVAILABLE: '网络结果未知。没有自动重试写入。', error_REVOKE_NOT_CONFIRMED: '服务端未确认撤销。本地凭据已保留。', error_AUTH_REQUIRED: '设备授权被拒绝。请在 Astelume 网站核对设备。', error_BACKEND_NOT_DEPLOYED: '服务端端点不可用。本地实现不代表已经部署。', error_HOST_ACCESS_DENIED: 'DSH 浏览器会话无法授权此操作。', error_OTHER: '操作未完成。请核对错误代码；不会显示凭据。',
      },
    };
    const css = `.dsh-astelume{color:var(--dsw-alias-label-primary);font:inherit;line-height:1.55;display:grid;gap:20px;min-width:0}.dsh-astelume *{box-sizing:border-box}.dsh-astelume section{display:grid;gap:12px;padding:16px 0;border-bottom:.5px solid var(--dsw-alias-border-l2)}.dsh-astelume h3,.dsh-astelume p{margin:0}.dsh-astelume h3{font-size:15px;font-weight:500}.dsh-astelume small{font-size:12px}.dsh-astelume .ast-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.dsh-astelume .ast-muted{opacity:.72}.dsh-astelume button,.dsh-astelume select,.dsh-astelume input[type=search],.dsh-astelume textarea{font:inherit;color:inherit;background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;padding:7px 10px;max-width:100%}.dsh-astelume button{cursor:pointer}.dsh-astelume button:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}.dsh-astelume :disabled{opacity:.5;cursor:not-allowed}.dsh-astelume :focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}.dsh-astelume label{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.dsh-astelume .ast-field{align-items:stretch;flex-direction:column}.dsh-astelume .ast-list{max-height:220px;overflow:auto;display:grid;gap:6px;padding:8px;border:.5px solid var(--dsw-alias-border-l2);border-radius:8px}.dsh-astelume pre,.dsh-astelume textarea{white-space:pre-wrap;overflow-wrap:anywhere;font-family:monospace;font-size:12px;width:100%}.dsh-astelume pre{max-height:260px;overflow:auto;margin:0}.dsh-astelume textarea{min-height:180px}.dsh-astelume code{overflow-wrap:anywhere}.dsh-astelume .ast-code{font-size:22px;letter-spacing:.1em}.dsh-astelume dl{display:grid;grid-template-columns:minmax(120px,auto) 1fr;gap:6px 16px;margin:0}.dsh-astelume dt{opacity:.72}.dsh-astelume dd{margin:0;overflow-wrap:anywhere}.dsh-astelume .ast-alert{border-left:3px solid currentColor;padding:8px 12px}.dsh-astelume table{font-size:12px;border-collapse:collapse;width:100%}.dsh-astelume th,.dsh-astelume td{text-align:left;padding:6px;border-bottom:.5px solid var(--dsw-alias-border-l2)}@media(max-width:600px){.dsh-astelume dl{grid-template-columns:1fr}.dsh-astelume dd{margin-bottom:8px}}`;
    async function request(path, method = 'GET', body, signal) {
      const response = await fetch(`${PREFIX}/${path}`, { method, signal, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: method === 'GET' ? { accept: 'application/json' } : { accept: 'application/json', 'content-type': 'application/json', 'x-astelume-action': '1' },
        ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }) });
      let value; try { value = await response.json(); } catch { throw new Error('INVALID_HOST_RESPONSE'); }
      if (!response.ok || value?.error) throw new Error(/^[A-Z][A-Z0-9_]{1,80}$/.test(value?.error) ? value.error : 'HOST_OPERATION_FAILED');
      return value;
    }
    function Page({ t, view }) {
      const [state, setState] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState(null);
      const [notice, setNotice] = React.useState(null);
      const [draft, setDraft] = React.useState(null);
      const [filter, setFilter] = React.useState('');
      const [proposal, setProposal] = React.useState('');
      const [proposalResult, setProposalResult] = React.useState(null);
      const [confirmRevoke, setConfirmRevoke] = React.useState(false);
      const lifetime = React.useRef(null);
      const activeAction = React.useRef(false);
      const adopt = React.useCallback(value => {
        setState(value);
        if (value?.config) setDraft(current => current ?? JSON.parse(JSON.stringify(value.config)));
      }, []);
      React.useEffect(() => {
        const controller = new AbortController(); lifetime.current = controller;
        request('status', 'GET', undefined, controller.signal).then(adopt).catch(e => { if (!controller.signal.aborted) setError(e.message); });
        return () => { controller.abort(); lifetime.current = null; };
      }, [adopt]);
      React.useEffect(() => {
        if (!state?.pending) return;
        const controller = new AbortController(); let timer;
        const tick = async () => {
          try { const next = await request('status', 'GET', undefined, controller.signal); if (!controller.signal.aborted) { adopt(next); if (next.pending) timer = setTimeout(tick, 2000); } }
          catch (e) { if (!controller.signal.aborted) setError(e.message); }
        };
        timer = setTimeout(tick, 2000);
        return () => { controller.abort(); clearTimeout(timer); };
      }, [Boolean(state?.pending), adopt]);
      const run = async (action, body, method = 'POST') => {
        if (activeAction.current || !lifetime.current) return;
        activeAction.current = true; setBusy(true); setError(null); setNotice(null);
        try {
          const result = await request(action, method, body, lifetime.current.signal);
          if (lifetime.current && !lifetime.current.signal.aborted) {
            if (action === 'config') { setDraft(result); setNotice('saved'); adopt(await request('status', 'GET', undefined, lifetime.current.signal)); }
            else if (action === 'routing-proposal') { setProposalResult(result); setNotice('proposalReady'); }
            else if (['status', 'refresh', 'start', 'cancel', 'forget'].includes(action)) { adopt(result); if (!result.connected) setDraft(null); }
            if (action === 'forget') setConfirmRevoke(false);
          }
        } catch (e) { if (lifetime.current && !lifetime.current.signal.aborted) setError(/^[A-Z][A-Z0-9_]{1,80}$/.test(e.message) ? e.message : 'HOST_OPERATION_FAILED'); }
        finally { activeAction.current = false; if (lifetime.current) setBusy(false); }
      };
      const button = (key, action, disabled = busy) => h('button', { type: 'button', disabled, onClick: action }, t(key));
      const muted = key => h('p', { className: 'ast-muted' }, t(key));
      const money = value => value ? `${value.amount} ${value.currency}` : t('unknown');
      const routes = state?.catalog ?? [];
      const enabled = draft?.config.enabled_models;
      const selection = draft?.config.selection;
      const models = [...new Set(routes.map(row => row.model))];
      const modify = change => setDraft(current => ({ ...current, config: { ...current.config, ...change } }));
      const admitted = routes.filter(row => enabled == null || enabled.includes(row.model));
      const selected = admitted.find(row => row.model === selection?.model && row.group === selection?.group && row.protocol === selection?.protocol);
      const selectableModels = [...new Set(admitted.map(row => row.model))];
      const selectableGroups = [...new Set(admitted.filter(row => row.model === selected?.model).map(row => row.group))];
      const selectableProtocols = admitted.filter(row => row.model === selected?.model && row.group === selected?.group);
      const choose = row => modify({ selection: row ? { model: row.model, group: row.group, protocol: row.protocol, reasoning: null } : null });
      const select = (key, value, items, onChange, none) => h('label', { className: 'ast-field' }, t(key), h('select', { value, disabled: busy || !items.length, onChange: e => onChange(e.target.value) }, none ? h('option', { value: '' }, t('noSelection')) : null, items.map(item => h('option', { key: item, value: item }, item))));
      const dirty = draft && JSON.stringify(draft) !== JSON.stringify(state?.config);
      if (view === 'summary') return h('span', null, t('summary'));
      return h('div', { className: 'dsh-astelume', 'aria-busy': busy }, h('style', null, css),
        h('section', null,
          h('div', { className: 'ast-row' }, h('strong', null, t(state?.connected ? 'connected' : 'disconnected')), button('refresh', () => run('refresh')), button('site', () => run('site'))),
          !state ? muted('loading') : null,
          state && !state.connected && !state.pending ? button('connect', () => run('start')) : null,
          state?.pending ? h('div', null, h('p', null, t('pending')), h('code', { className: 'ast-code' }, state.pending.user_code),
            h('p', null, `${t('expires')}: ${new Date(state.pending.expires_at).toLocaleString()}`), muted('pendingNote'),
            h('div', { className: 'ast-row' }, button('authorize', () => run('open')), button('cancel', () => run('cancel')))) : null,
          state?.failure ? h('div', { role: 'alert' }, `${t('pollFailure')}: ${state.failure}`) : null,
          state?.connected ? h('div', null, !confirmRevoke ? button('revoke', () => setConfirmRevoke(true)) : h('div', { className: 'ast-alert' }, muted('revokeNote'),
            h('div', { className: 'ast-row' }, button('revokeConfirm', () => run('forget')), button('cancelConfirm', () => setConfirmRevoke(false))))) : null,
          error ? h('div', { role: 'alert', className: 'ast-alert' }, h('p', null, t(`error_${Object.hasOwn(dictionaries.en, `error_${error}`) ? error : 'OTHER'}`)), h('small', null, `${t('code')}: ${error}`)) : null,
          notice ? h('p', { role: 'status' }, t(notice)) : null,
          state?.errors && Object.keys(state.errors).length ? h('div', { role: 'alert' }, t('problems'), h('ul', null, Object.entries(state.errors).map(([key, value]) => h('li', { key }, `${key}: ${value}`)))) : null),
        state?.connected ? h(React.Fragment, null,
          h('section', null, h('h3', null, t('account')), h('dl', null,
            h('dt', null, t('account')), h('dd', null, state.account?.display_name ?? t('unknown')),
            h('dt', null, t('group')), h('dd', null, state.account?.group ?? t('unknown')),
            h('dt', null, t('balance')), h('dd', null, money(state.account?.balance)),
            h('dt', null, t('spent')), h('dd', null, money(state.account?.usage?.spent)),
            h('dt', null, t('tokens')), h('dd', null, state.account?.usage?.tokens ?? t('unknown')),
            h('dt', null, t('period')), h('dd', null, state.account?.usage?.period ?? t('unknown'))), h('div', { className: 'ast-row' }, button('recharge', () => run('recharge')), button('invitations', () => run('invitations'))), muted('reward')),
          h('section', null, h('h3', null, t('models')), muted('catalogNote'),
            !routes.length ? muted('noRoutes') : null,
            draft ? h(React.Fragment, null,
              h('span', null, `${t('version')}: ${draft.version}${dirty ? ` · ${t('draft')}` : ''}`),
              h('label', null, h('input', { type: 'checkbox', checked: enabled !== null, disabled: busy, onChange: e => modify({ enabled_models: e.target.checked ? [...models] : null }) }), t('whitelist')),
              enabled !== null ? h(React.Fragment, null, h('input', { type: 'search', 'aria-label': t('modelFilter'), value: filter, onChange: e => setFilter(e.target.value) }),
                h('div', { className: 'ast-list' }, models.filter(name => name.toLowerCase().includes(filter.toLowerCase())).map(name => h('label', { key: name }, h('input', { type: 'checkbox', checked: enabled.includes(name), disabled: busy, onChange: e => modify({ enabled_models: e.target.checked ? [...enabled, name] : enabled.filter(x => x !== name), ...(selection?.model === name && !e.target.checked ? { selection: null } : {}) }) }), name)))) : muted('all'),
              select('model', selected?.model ?? '', selectableModels, model => choose(admitted.find(row => row.model === model)), true),
              select('group', selected?.group ?? '', selectableGroups, group => choose(admitted.find(row => row.model === selected?.model && row.group === group && row.protocol === selected?.protocol) ?? admitted.find(row => row.model === selected?.model && row.group === group)), false),
              select('protocol', selected?.protocol ?? '', [...new Set(selectableProtocols.map(row => row.protocol))], protocol => choose(selectableProtocols.find(row => row.protocol === protocol)), false),
              h('label', { className: 'ast-field' }, t('reasoning'), h('select', { value: selection?.reasoning ?? '', disabled: busy || !selected?.reasoning.length, onChange: e => modify({ selection: { ...selection, reasoning: e.target.value || null } }) }, h('option', { value: '' }, t('defaultReasoning')), (selected?.reasoning ?? []).map(level => h('option', { key: level, value: level }, level)))),
              muted('selectionNote'), h('div', { className: 'ast-row' }, button('save', () => run('config', draft, 'PUT'), busy || !dirty || Object.keys(state.errors ?? {}).some(key => ['config', 'routing', 'catalog'].includes(key))), button('reset', () => setDraft(JSON.parse(JSON.stringify(state.config))), busy || !dirty))) : null,
            h('details', null, h('summary', null, t('evidence')), h('div', { style: { overflowX: 'auto' } }, h('table', null,
              h('thead', null, h('tr', null, ['model', 'group', 'protocol', 'ratio', 'evidence'].map(key => h('th', { key }, t(key))))),
              h('tbody', null, routes.map(row => h('tr', { key: row.id }, [row.model, row.group, row.protocol, row.ratio ?? t('unknown'), row.protocol_evidence].map((value, i) => h('td', { key: i }, value))))))))),
          h('section', null, h('h3', null, t('routing')), state.routing?.legacy ? muted('legacy') : null, h('pre', null, JSON.stringify(state.routing, null, 2)), muted('routingFields'), muted('legacyReset'), muted('policyNote'),
            h('details', null, h('summary', null, t('proposal')), h('label', { className: 'ast-field' }, t('proposal'), h('textarea', { value: proposal, onChange: e => setProposal(e.target.value), spellCheck: false, disabled: busy })),
              button('validateProposal', () => { try { run('routing-proposal', JSON.parse(proposal)); } catch { setError('INVALID_JSON'); } }, busy || !proposal), proposalResult ? h('pre', null, JSON.stringify(proposalResult, null, 2)) : null))) : null,
        h('section', null, h('h3', null, t('media')), muted('mediaNote'), state?.updated_at ? h('small', { className: 'ast-muted' }, `${t('updated')}: ${state.updated_at}`) : null));
    }
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, dictionaries), 'dsh-astelume locale');
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({ name: 'plugins.bundle.config', key: NS, locale: NS }, Page));
      },
    };
  },
});
