import React from 'react';
import { dictionaries } from './i18n.js';
import { css } from './styles.js';
import { formatQuota, request } from './api.js';

const safeCode = code => typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,80}$/.test(code) ? code : 'HOST_OPERATION_FAILED';
const selectedBy = (list, id) => list === null || list?.includes(id) === true;
const checkedList = (items, list, id, checked) => items.filter(item => item === id ? checked : selectedBy(list, item));

export function Page({ t, view }) {
  const h = React.createElement;
  const [state, setState] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState(null);
  const [notice, setNotice] = React.useState(null);
  const [endpoint, setEndpoint] = React.useState('');
  const [apiKey, setApiKey] = React.useState('');
  const [draft, setDraft] = React.useState(null);
  const [filter, setFilter] = React.useState('');
  const [range, setRange] = React.useState('day');
  const [usage, setUsage] = React.useState(null);
  const [refreshIndex, setRefreshIndex] = React.useState(0);
  const [proposal, setProposal] = React.useState('');
  const [proposalResult, setProposalResult] = React.useState(null);
  const [routingMode, setRoutingMode] = React.useState('fixed');
  const [routingGroups, setRoutingGroups] = React.useState('');
  const [routingCustom, setRoutingCustom] = React.useState('{}');
  const [routingCeiling, setRoutingCeiling] = React.useState('1');
  const [routingRpm, setRoutingRpm] = React.useState('30');
  const [confirmRevoke, setConfirmRevoke] = React.useState(false);
  const [localReset, setLocalReset] = React.useState(null);
  const [acknowledgeUnknown, setAcknowledgeUnknown] = React.useState(false);
  const [copied, setCopied] = React.useState(null);
  const lifetime = React.useRef(null);
  const activeAction = React.useRef(false);
  const lastStatus = React.useRef(null);
  const pollEpoch = React.useRef(0);
  const mode = state?.connected ? state.auth_mode : null;
  const device = mode === 'device';
  const connection = state?.preferences_write?.connection;
  const pending = state?.pending;
  const canReadUsage = device && !state.scope_status?.account && !state.errors?.grant &&
    (!state.grant || state.grant.scopes?.includes('account:read'));

  const adopt = React.useCallback(value => {
    const previous = lastStatus.current;
    lastStatus.current = value;
    if (previous?.base_url !== value.base_url || value.connected || value.pending) {
      setEndpoint(value.base_url ?? ''); setApiKey('');
    }
    if (!previous?.connected || !value.connected || value.auth_mode !== previous.auth_mode ||
        value.preferences_write?.connection !== previous.preferences_write?.connection ||
        value.grant?.device_id !== previous.grant?.device_id) {
      setConfirmRevoke(false); setLocalReset(null); setAcknowledgeUnknown(false);
      setDraft(null); setFilter(''); setUsage(null); setRange('day');
      setProposal(''); setProposalResult(null); setRoutingMode('fixed'); setRoutingGroups('');
      setRoutingCustom('{}'); setRoutingCeiling('1'); setRoutingRpm('30');
    }
    if (previous?.pending?.user_code !== value.pending?.user_code) setCopied(null);
    if (previous?.pending && !value.pending) setNotice(null);
    setState(value);
  }, []);

  React.useEffect(() => {
    if (view === 'summary') return;
    const controller = new AbortController(); lifetime.current = controller;
    request('status', 'GET', undefined, controller.signal).then(next => {
      if (!controller.signal.aborted) adopt(next);
    }).catch(e => { if (!controller.signal.aborted) setError(safeCode(e.message)); });
    return () => { controller.abort(); lifetime.current = null; };
  }, [adopt, view]);

  React.useEffect(() => {
    if (!pending || view === 'summary') return;
    const controller = new AbortController(); let timer; let running = false;
    const tick = async () => {
      if (running || controller.signal.aborted) return;
      running = true;
      const epoch = pollEpoch.current;
      try {
        if (activeAction.current) return;
        const next = await request('status', 'GET', undefined, controller.signal);
        if (!controller.signal.aborted && epoch === pollEpoch.current) adopt(next);
      } catch (e) {
        if (!controller.signal.aborted && epoch === pollEpoch.current) setError(safeCode(e.message));
      } finally {
        running = false;
        if (!controller.signal.aborted && lastStatus.current?.pending) timer = setTimeout(tick, 2000);
      }
    };
    const onResume = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      clearTimeout(timer); tick();
    };
    timer = setTimeout(tick, 2000);
    if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', onResume);
    if (typeof window !== 'undefined') window.addEventListener?.('focus', onResume);
    return () => {
      controller.abort(); clearTimeout(timer);
      if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', onResume);
      if (typeof window !== 'undefined') window.removeEventListener?.('focus', onResume);
    };
  }, [pending?.user_code, adopt, view]);

  React.useEffect(() => {
    setUsage(null);
    if (!canReadUsage || view === 'summary') return;
    const controller = new AbortController();
    request(`usage?range=${range}`, 'GET', undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) setUsage(result?.available === true && result.range === range && result.totals
        ? result : { available: false, reason: result?.reason });
    }).catch(e => {
      if (!controller.signal.aborted) setUsage({ available: false, reason: e.message });
    });
    return () => controller.abort();
  }, [canReadUsage, connection, state?.grant?.device_id, range, refreshIndex, view]);

  React.useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  const run = async (action, body, method = 'POST') => {
    const signal = lifetime.current?.signal;
    // Do not let an old render submit a write after a refresh or a connection change.
    if (activeAction.current || !signal || signal.aborted || state !== lastStatus.current) return;
    ++pollEpoch.current;
    activeAction.current = true; setBusy(true); setError(null); setNotice(null);
    if (action === 'api-key' || action === 'start' || action === 'endpoint') setApiKey('');
    try {
      const result = await request(action, method, body, signal);
      if (signal.aborted) return;
      if (action === 'routing-proposal') {
        setProposalResult(result); setNotice('proposalReady');
      } else if (action === 'routing') {
        setNotice('routingSaved'); setProposalResult(null);
        const next = await request('refresh', 'POST', {}, signal);
        if (!signal.aborted) adopt(next);
      } else if (action === 'local-reset/prepare') {
        setLocalReset(result); setAcknowledgeUnknown(false); setConfirmRevoke(false);
      } else if (action === 'local-reset/cancel') {
        setLocalReset(null); setAcknowledgeUnknown(false);
      } else if (action === 'open') {
        setNotice(null);
      } else if (!['site', 'recharge', 'invitations'].includes(action)) {
        adopt(result);
        if (action === 'start' && result.browser_opened === false) setNotice('browserFallback');
        if (action === 'refresh') setRefreshIndex(index => index + 1);
        if (action === 'local-reset/confirm') setNotice('localResetDone');
        if (action === 'whitelist') setDraft(null);
        if (['whitelist', 'image-settings', 'endpoint'].includes(action)) setNotice('saved');
      }
    } catch (e) {
      if (signal.aborted) return;
      setError(safeCode(e.message));
      if (action === 'forget') setConfirmRevoke(false);
      if (action === 'local-reset/confirm') { setLocalReset(null); setAcknowledgeUnknown(false); }
      if (action === 'whitelist') setDraft({ models: body.enabled_models });
      if (['whitelist', 'image-settings', 'api-key', 'endpoint'].includes(action)) {
        // Reconcile an unknown write outcome once; never replay the request or the key.
        try {
          const next = await request('status', 'GET', undefined, signal);
          if (!signal.aborted) adopt(next);
        } catch { /* Keep the original error. */ }
      }
    } finally { activeAction.current = false; if (!signal.aborted) setBusy(false); }
  };

  const copy = async (kind, value) => {
    try {
      await globalThis.navigator.clipboard.writeText(value);
      if (lastStatus.current?.pending?.user_code === pending.user_code) setCopied(kind);
    } catch { setError('CLIPBOARD_UNAVAILABLE'); }
  };
  const button = (key, onClick, disabled = busy, props = {}) => h('button', { type: 'button', disabled, onClick, ...props }, t(key));
  const muted = key => h('p', { className: 'ast-muted' }, t(key));
  const row = (...children) => h('div', { className: 'ast-row' }, ...children);
  const stack = (...children) => h('div', { className: 'ast-stack' }, ...children);
  const heading = (key, ...actions) => h('div', { className: 'ast-card-hdr' }, h('h3', null, t(key)), ...actions);
  const stat = (key, value, sub) => h('div', { className: 'ast-stat' },
    h('span', { className: 'ast-stat-lbl' }, t(key)), h('span', { className: 'ast-stat-val' }, value),
    sub ? h('small', { className: 'ast-stat-sub' }, sub) : null);
  const money = (value, unit) => formatQuota(typeof value === 'number' ? { amount: value } : value, unit, t('unknown'));
  const count = value => Number.isSafeInteger(value) ? value.toLocaleString() : t('unknown');

  if (view === 'summary') return h('span', null, t('summary'));

  function usageOverview() {
    const totals = canReadUsage && usage?.range === range ? usage.totals : null;
    const spent = money(totals?.quota, usage?.quota_per_unit);
    const tokens = Number.isSafeInteger(totals?.prompt_tokens) && Number.isSafeInteger(totals?.completion_tokens)
      ? totals.prompt_tokens + totals.completion_tokens : null;
    const shares = totals && Array.isArray(usage.models) ? usage.models : [];
    return h('div', { className: 'ast-stack ast-divider' },
      heading('usage', h('div', { className: 'ast-choices', role: 'group', 'aria-label': t('period') },
        ['day', 'week', 'month'].map(key => button(key, () => { if (key !== range) { setUsage(null); setRange(key); } }, !canReadUsage,
          { key, 'aria-pressed': range === key })))),
      !canReadUsage ? muted('usageUnavailable') : !usage ? muted('loading') : !totals ? h('p', { className: 'ast-muted', role: 'status' },
        t('usageUnavailable'), usage.reason ? ` · ${safeCode(usage.reason)}` : null) : h(React.Fragment, null,
        h('div', { className: 'ast-stat-grid' }, stat('spent', spent.primary, spent.native),
          stat('tokens', count(tokens), `${t('input')}: ${count(totals.prompt_tokens)} · ${t('output')}: ${count(totals.completion_tokens)}`),
          stat('requests', count(totals.requests))),
        shares.length ? h('div', { className: 'ast-list' }, h('h4', null, t('modelShare')), shares.map(item => {
          const share = totals.quota > 0 ? Math.min(100, Math.max(0, item.quota * 100 / totals.quota)) : 0;
          return h('div', { key: item.model, className: 'ast-share' },
            h('span', null, item.model, ' · ', money(item.quota, usage.quota_per_unit).primary),
            h('progress', { 'aria-label': item.model, value: share, max: 100 }), `${Number(share.toFixed(1))}%`);
        })) : muted('noUsage')));
  }

  function disconnect() {
    if (mode === 'env') return muted('envDisconnect');
    if (!device && mode !== 'api_key') return null;
    if (localReset && device) return h('div', { className: 'ast-alert ast-stack', role: 'group', 'aria-label': t('localResetConfirm') },
      muted('localResetNote'), h('label', null, h('input', { type: 'checkbox', checked: acknowledgeUnknown,
        disabled: busy, onChange: e => setAcknowledgeUnknown(e.target.checked) }), t('localResetAck')),
      row(button('localResetConfirm', () => acknowledgeUnknown && run('local-reset/confirm', {
        confirmation: localReset.confirmation, acknowledge_revocation_unknown: true,
      }), busy || !acknowledgeUnknown), button('localResetKeep', () => run('local-reset/cancel', { confirmation: localReset.confirmation }))));
    if (confirmRevoke) return h('div', { className: 'ast-alert ast-stack' }, muted(device ? 'revokeNote' : 'removeKeyNote'),
      row(button(device ? 'revokeConfirm' : 'removeKey', () => device ? run('forget') : run('api-key', {}, 'DELETE')),
        button('cancelConfirm', () => setConfirmRevoke(false))));
    return row(button('revoke', () => setConfirmRevoke(true)), device && button('localDisconnect', () => run('local-reset/prepare')));
  }

  function account() {
    if (!state) return muted('loading');
    if (pending) {
      const url = pending.verification_uri_complete || pending.verification_uri;
      return stack(h('p', null, t('pending')),
        h('div', { className: 'ast-code-box' }, h('code', { className: 'ast-code' }, pending.user_code),
          button(copied === 'code' ? 'copied' : 'copyCode', () => copy('code', pending.user_code), false)),
        url && h('div', { className: 'ast-code-box' }, h('code', { className: 'ast-url ast-stretch' }, url),
          button(copied === 'url' ? 'copied' : 'copyLink', () => copy('url', url), false)),
        h('small', null, `${t('expires')}: ${new Date(pending.expires_at).toLocaleString()}`),
        muted('pendingNote'), pending.last_error && h('div', { role: 'status', className: 'ast-notice' }, `${t('pollRetrying')}: ${safeCode(pending.last_error)}`),
        row(button('authorize', () => run('open')), button('cancel', () => run('cancel'))));
    }
    if (!state.connected) {
      const changed = endpoint.trim() !== (state.base_url ?? '');
      return stack(muted('connectNote'), row(button('connect', () => !changed && run('start', {}), busy || changed, { className: 'ast-main' })),
        changed && muted('saveEndpointFirst'),
        h('details', { onToggle: e => { if (!e.currentTarget.open) setApiKey(''); } }, h('summary', null, t('useKey')),
          stack(muted('keyLimits'), h('code', { className: 'ast-url' }, state.base_url),
            h('label', { className: 'ast-field' }, t('keyLabel'), h('input', {
              type: 'password', value: apiKey, autoComplete: 'off', spellCheck: false, disabled: busy,
              onChange: e => setApiKey(e.target.value),
            })), row(button('saveKey', () => !changed && apiKey.trim() && run('api-key', {
              api_key: apiKey.trim(), base_url: state.base_url,
            }, 'PUT'), busy || changed || !apiKey.trim())), muted('envNote'))));
    }
    const balance = money(state.account?.balance, state.account?.quota_per_unit);
    return stack(row(h('strong', null, device ? state.account?.display_name ?? t('unknown') : t('keyLabel')),
      h('span', { className: 'ast-badge' }, t(`mode_${mode}`)),
      device && state.account?.group && h('span', { className: 'ast-muted' }, state.account.group)),
      device ? row(stat('balance', balance.primary, balance.native), button('recharge', () => run('recharge')),
        button('invitations', () => run('invitations'))) : muted('keyLimits'),
      device && muted('reward'), disconnect(), device && usageOverview());
  }

  const routes = state?.catalog ?? [];
  const imageRows = device ? state.image_catalog ?? [] : [];
  const config = state?.config?.config;
  const writable = Boolean(state?.connected && connection && state.preferences_write?.available && config && Number.isSafeInteger(state.config.version));
  const revision = { version: state?.config?.version, connection };
  const models = [...new Set([...routes, ...imageRows].map(item => item.model))];

  function whitelist() {
    const enabled = draft ? draft.models : config?.enabled_models;
    const selected = models.filter(name => selectedBy(enabled, name));
    const results = models.filter(name => name.toLowerCase().includes(filter.trim().toLowerCase()));
    const selection = config?.selection;
    const staleSelection = selection && (!selectedBy(config.enabled_models, selection.model) || !routes.some(item =>
      item.model === selection.model && item.group === selection.group && item.protocol === selection.protocol &&
      (selection.reasoning == null || item.reasoning?.includes(selection.reasoning))));
    const save = enabled_models => writable && run('whitelist', { enabled_models, ...revision }, 'PUT');
    return h('section', { className: 'ast-card' }, heading('models',
      h('span', { className: 'ast-badge' }, enabled === null ? t('all') : `${selected.length} / ${models.length}`)),
      muted('whitelist'),
      !writable && muted(state.preferences_write?.reason === 'CATALOG_SCOPE_REQUIRED' ? 'error_CATALOG_SCOPE_REQUIRED' : 'preferencesUnavailable'),
      draft && h('div', { role: 'alert', className: 'ast-alert ast-stack' }, t('draft'),
        row(button('save', () => save(enabled === null ? null : selected), busy || !writable), button('reset', () => { setDraft(null); setError(null); }))),
      row(h('input', { type: 'search', className: 'ast-stretch', 'aria-label': t('modelFilter'), placeholder: t('modelFilter'),
        value: filter, onChange: e => setFilter(e.target.value) }),
      button('showAll', () => save(null), busy || !writable), button('selectAll', () => save(models), busy || !writable || !models.length),
      button('clearAll', () => save([]), busy || !writable)),
      results.length ? h('div', { className: 'ast-list' }, results.map(name => h('label', { key: name },
        h('input', { type: 'checkbox', checked: selectedBy(enabled, name), disabled: busy || !writable,
          onChange: e => save(checkedList(models, enabled, name, e.target.checked)) }), name))) : muted(models.length ? 'pickerNoMatch' : 'noRoutes'),
      staleSelection && !draft && row(button('clearUnavailableSelection', () => save(enabled === null ? null : selected), busy || !writable)));
  }

  function media() {
    const permitted = imageRows.filter(item => selectedBy(config?.enabled_models, item.model));
    const ids = permitted.map(item => item.id);
    const selected = state.image_models == null ? null : ids.filter(id => state.image_models.includes(id));
    const hasChoice = Boolean((selected ?? ids).length);
    const enabled = config?.image_generation === true;
    const allowed = writable && !draft && state.image_tool?.authorized === true;
    const canSwitch = allowed && (enabled || hasChoice && state.image_tool.can_enable === true);
    const update = (next, choices) => allowed && run('image-settings', { enabled: next, models: choices, ...revision }, 'PUT');
    const toggle = event => {
      const next = event.target.checked;
      // A catalog refresh, checkbox edit, or synthetic change must not opt the user into spending.
      if (!canSwitch || next === enabled || (next && event.isTrusted !== true)) return;
      return update(next, selected);
    };
    const choose = (id, checked) => {
      const choices = checkedList(ids, selected, id, checked);
      return update(enabled && hasChoice && choices.length > 0, choices);
    };
    return h('section', { className: 'ast-card' }, heading('media', h('label', null,
      h('input', { type: 'checkbox', role: 'switch', 'aria-label': t('enableImages'), checked: enabled, disabled: busy || !canSwitch,
        onChange: toggle }), t(enabled ? 'imageEnabled' : 'imageDisabled'))),
      h('p', null, t('enableImagesNote')), muted('mediaNote'),
      !writable && muted(state.preferences_write?.reason === 'CATALOG_SCOPE_REQUIRED' ? 'imagePreferencesScope' : 'imagePreferencesUnavailable'),
      draft && muted('imagePreferencesDraft'), !hasChoice && permitted.length > 0 && muted('selectImage'),
      permitted.length ? h('div', { className: 'ast-list', 'aria-label': t('imageCatalog') }, permitted.map(item =>
        h('label', { key: item.id }, h('input', { type: 'checkbox', checked: selectedBy(selected, item.id), disabled: busy || !allowed,
          value: item.id, onChange: e => choose(item.id, e.target.checked) }),
        h('span', { className: 'ast-stretch' }, [item.model, item.group, item.mode].filter(Boolean).join(' · ')),
        h('small', { className: 'ast-muted' }, item.max_quota == null ? t('priceUnknown') : `≤ ${money(item.max_quota, state.account?.quota_per_unit).primary}`))))
        : muted(imageRows.length ? 'enableModelFirst' : 'imageUnavailable'));
  }

  function routing() {
    const groups = [...new Set([...routes.map(item => item.group), ...Object.values(state.routing?.authorization?.model_groups ?? {}).flat()])];
    const active = routingGroups.split(',').map(v => v.trim()).filter(Boolean);
    const writableRoute = state.routing_write?.available === true && Boolean(state.routing?.authorization);
    const toggle = group => setRoutingGroups(routingMode === 'fixed' ? group :
      (active.includes(group) ? active.filter(name => name !== group) : [...active, group]).join(', '));
    const load = () => {
      const policy = state.routing.policy;
      setRoutingMode(policy?.mode ?? 'fixed'); setRoutingGroups((policy?.groups ?? []).join(', '));
      setRoutingCustom(JSON.stringify(policy?.model_groups ?? {}, null, 2));
      setRoutingCeiling(String(policy?.max_group_ratio ?? state.routing.authorization.max_group_ratio ?? 1));
      setRoutingRpm(String(policy?.max_requests_per_minute ?? 30));
    };
    const save = () => {
      try {
        return run('routing', {
          version: state.routing.version, mode: routingMode, groups: routingMode === 'custom' ? [] : active,
          model_groups: routingMode === 'custom' ? JSON.parse(routingCustom) : {},
          max_group_ratio: Number(routingCeiling), max_requests_per_minute: Number(routingRpm),
          auto_failover: routingMode !== 'fixed', include_future_models: false,
        }, 'PUT');
      } catch { setError('INVALID_JSON'); }
    };
    const submit = write => {
      try { return write ? run('routing', JSON.parse(proposal), 'PUT') : run('routing-proposal', JSON.parse(proposal)); }
      catch { setError('INVALID_JSON'); }
    };
    return h('details', null, h('summary', null, t('routing')), stack(
      state.routing?.legacy && muted('legacy'), muted('routingFields'), muted('legacyReset'), muted('policyNote'),
      writableRoute ? stack(row(button('loadRouting', load)),
        h('label', { className: 'ast-field' }, t('routingMode'),
          h('select', { value: routingMode, disabled: busy, onChange: e => setRoutingMode(e.target.value) },
            ['fixed', 'auto', 'custom'].map(key => h('option', { key, value: key }, t(key))))),
        routingMode === 'custom'
          ? h('label', { className: 'ast-field' }, t('customGroups'), h('textarea', { value: routingCustom, disabled: busy, onChange: e => setRoutingCustom(e.target.value) }))
          : stack(groups.length > 0 && h('div', { className: 'ast-chips', role: 'group', 'aria-label': t('routingGroupsSelect') }, groups.map(group =>
            h('button', { key: group, type: 'button', disabled: busy, className: 'ast-chip', 'aria-pressed': active.includes(group), onClick: () => toggle(group) }, group))),
          h('label', { className: 'ast-field' }, t('groups'), h('input', { value: routingGroups, disabled: busy, onChange: e => setRoutingGroups(e.target.value) }))),
        h('div', { className: 'ast-stat-grid' },
          h('label', { className: 'ast-field' }, t('ceiling'), h('input', { type: 'number', min: 0, max: state.routing.authorization.max_group_ratio, step: 'any', value: routingCeiling, disabled: busy, onChange: e => setRoutingCeiling(e.target.value) })),
          h('label', { className: 'ast-field' }, t('rpm'), h('input', { type: 'number', min: 1, max: 10000, value: routingRpm, disabled: busy, onChange: e => setRoutingRpm(e.target.value) }))),
        row(button('routingWrite', save)), muted('routingWriteNote')) : muted('routingRejected'),
      h('pre', null, JSON.stringify(state.routing, null, 2)),
      h('label', { className: 'ast-field' }, t('proposal'), h('textarea', { value: proposal, onChange: e => { setProposal(e.target.value); setProposalResult(null); }, spellCheck: false, disabled: busy })),
      row(button('validateProposal', () => submit(false), busy || !proposal), button('applyProposal', () => submit(true), busy || !proposal || !writableRoute)),
      proposalResult && h('pre', null, JSON.stringify(proposalResult, null, 2))));
  }

  function diagnostics() {
    return h('details', null, h('summary', null, t('diagnostics')), stack(
      state.updated_at && h('small', null, `${t('updated')}: ${state.updated_at}`),
      config && h('small', null, `${t('version')}: ${state.config.version}`),
      state.compact_catalog && muted('compact'),
      device && state.backend_mode && state.backend_mode !== 'unknown' && muted(state.backend_mode === 'legacy' ? 'backendLegacy' : 'backendScoped'),
      device && state.grant && stack(h('small', null, `${t('grantedScopes')}: ${state.grant.scopes?.join(', ') ?? t('unknown')}`),
        h('small', null, `${t('expiresAt')}: ${state.grant.expires_at ? new Date(state.grant.expires_at * 1000).toLocaleString() : t('unknown')}`)),
      muted('catalogNote'), h('div', { className: 'ast-table' }, h('table', null,
        h('thead', null, h('tr', null, ['model', 'group', 'protocol', 'ratio', 'evidence'].map(key => h('th', { key }, t(key))))),
        h('tbody', null, routes.map(item => h('tr', { key: item.id }, [item.model, item.group, item.protocol, item.ratio ?? t('unknown'), item.protocol_evidence]
          .map((value, i) => h('td', { key: i }, value))))))),
      device && imageRows.length > 0 && stack(muted('imageCatalogNote'), h('div', { className: 'ast-list' }, imageRows.map(item =>
        h('div', { key: item.id }, h('strong', null, `${item.model} · ${item.group} · ${item.mode}`),
          h('p', { className: 'ast-muted' }, `${item.sizes?.join(', ')} · ${t('imageQuality')}: ${item.qualities?.join(', ') || t('nativeDefault')} · ${t('imageCount')}: ${item.counts?.join(', ')} · ${t('imageReference')}: ${item.max_reference_images} · ${t('imageMask')}: ${item.supports_mask ? '✓' : '—'}`),
          h('p', { className: 'ast-muted' }, `${t('price')}: ${item.pricing_mode} · ${item.max_quota ?? t('unknown')} SITE_QUOTA · ${item.pricing_source}`)))), muted('imageUse')),
      device && Boolean(state.image_attempts?.length) && stack(h('h4', null, t('imageAttempts')), h('pre', null, JSON.stringify(state.image_attempts, null, 2)))));
  }

  function advanced() {
    const locked = Boolean(state.connected || pending);
    const changed = endpoint.trim() && endpoint.trim() !== state.base_url;
    return h('details', { className: 'ast-divider' }, h('summary', null, t('advanced')), stack(
      h('label', { className: 'ast-field' }, t('endpoint'), h('input', { type: 'url', value: endpoint, disabled: busy || locked,
        autoComplete: 'off', spellCheck: false, onChange: e => { setEndpoint(e.target.value); setApiKey(''); } })),
      muted(locked ? 'endpointLocked' : 'endpointNote'),
      !locked && row(button('saveEndpoint', () => changed && run('endpoint', { base_url: endpoint.trim() }, 'PUT'), busy || !changed)),
      row(button('localStatus', () => run('status', undefined, 'GET')), button('site', () => run('site'))),
      pending?.requested_scopes && h('small', null, `${t('requestedScopes')}: ${pending.requested_scopes.join(', ')}`),
      device && routing(), state.connected && diagnostics()));
  }

  return h('div', { className: 'dsh-astelume', 'aria-busy': busy }, h('style', null, css),
    h('section', { className: 'ast-card' }, heading('account', row(
      h('span', { className: `ast-badge ${state?.connected ? 'ast-badge-ok' : ''}` }, t(state?.connected ? 'connected' : 'disconnected')),
      state?.connected && button('refresh', () => run('refresh')))),
    account(), !state && error && row(button('localStatus', () => run('status', undefined, 'GET'))),
    state?.failure && h('div', { role: 'alert', className: 'ast-alert' }, `${t('pollFailure')}: ${safeCode(state.failure)}`),
    error && h('div', { role: 'alert', className: 'ast-alert' },
      h('p', null, t(`error_${Object.hasOwn(dictionaries.en, `error_${error}`) ? error : 'OTHER'}`)),
      h('small', null, `${t('code')}: ${error}`)),
    notice && h('p', { role: 'status', className: 'ast-notice' }, t(notice)),
    state?.errors && Object.keys(state.errors).length > 0 && h('div', { role: 'alert', className: 'ast-alert' }, t('problems'),
      h('ul', null, Object.entries(state.errors).map(([key, value]) => h('li', { key }, `${key}: ${safeCode(value)}`))))),
    state?.connected && whitelist(), device && media(), state && advanced());
}
