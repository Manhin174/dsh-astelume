import React from 'react';
import { dictionaries } from './i18n.js';
import { css } from './styles.js';
import { formatQuota, request } from './api.js';

export function Page({ t, view }) {
  const h = React.createElement;
  const [state, setState] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState(null);
  const [notice, setNotice] = React.useState(null);
  const [draft, setDraft] = React.useState(null);
  const [filter, setFilter] = React.useState('');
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
  const [imageEnableReview, setImageEnableReview] = React.useState(null);
  const [requestedScopes, setRequestedScopes] = React.useState(['inference', 'account:read', 'catalog:read']);
  const [copied, setCopied] = React.useState(false);
  const lifetime = React.useRef(null);
  const activeAction = React.useRef(false);
  const lastStatus = React.useRef(null);

  const adopt = React.useCallback(value => {
    const previous = lastStatus.current;
    lastStatus.current = value;
    const sameConnection = value.connected && previous?.connected &&
      value.preferences_write?.connection === previous.preferences_write?.connection;
    setState(value);
    setDraft(current => sameConnection && current && JSON.stringify(current) !== JSON.stringify(previous.config)
      ? current : value.config ?? null);
    if (!sameConnection || !value.image_tool?.can_enable || previous.config?.version !== value.config?.version) setImageEnableReview(null);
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
      try {
        const next = await request('status', 'GET', undefined, controller.signal);
        if (!controller.signal.aborted) { adopt(next); if (next.pending) timer = setTimeout(tick, 2000); }
      } catch (e) { if (!controller.signal.aborted) setError(e.message); }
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
        if (action === 'config') {
          setImageEnableReview(null); setNotice('saved');
          adopt({ ...lastStatus.current, config: result });
          setDraft(result);
          adopt(await request('status', 'GET', undefined, lifetime.current.signal));
        } else if (action === 'routing-proposal') {
          setProposalResult(result); setNotice('proposalReady');
        } else if (action === 'routing') {
          setNotice('routingSaved');
          adopt(await request('refresh', 'POST', {}, lifetime.current.signal));
        } else if (action === 'local-reset/prepare') {
          setLocalReset(result); setAcknowledgeUnknown(false); setConfirmRevoke(false);
        } else if (action === 'local-reset/cancel') {
          setLocalReset(null); setAcknowledgeUnknown(false);
        } else if (action === 'image-enable/prepare') {
          setImageEnableReview(result);
        } else if (action === 'image-enable/cancel') {
          setImageEnableReview(null);
        } else if (['status', 'refresh', 'start', 'cancel', 'forget', 'local-reset/confirm'].includes(action)) {
          adopt(result);
          if (!result.connected) { setLocalReset(null); setAcknowledgeUnknown(false); }
        }
        if (action === 'forget' || action === 'local-reset/confirm') { setConfirmRevoke(false); setLocalReset(null); setAcknowledgeUnknown(false); }
        if (action === 'local-reset/confirm') { setProposal(''); setProposalResult(null); setNotice('localResetDone'); }
      }
    } catch (e) {
      if (lifetime.current && !lifetime.current.signal.aborted) {
        setError(/^[A-Z][A-Z0-9_]{1,80}$/.test(e.message) ? e.message : 'HOST_OPERATION_FAILED');
        if (action === 'local-reset/confirm') { setLocalReset(null); setAcknowledgeUnknown(false); }
        if (action === 'image-enable/prepare' || action === 'config' && body?.confirmation) setImageEnableReview(null);
        if (['config', 'image-enable/prepare'].includes(action)) {
          const signal = lifetime.current.signal;
          try { const next = await request('status', 'GET', undefined, signal); if (!signal.aborted) adopt(next); }
          catch { /* Keep the original error and draft. */ }
        }
      }
    } finally { activeAction.current = false; if (lifetime.current) setBusy(false); }
  };

  const button = (key, action, disabled = busy) => h('button', { type: 'button', disabled, onClick: action }, t(key));
  const muted = key => h('p', { className: 'ast-muted' }, t(key));
  const routes = state?.catalog ?? [];
  const enabled = draft?.config.enabled_models;
  const selection = draft?.config.selection;
  const imageRows = state?.image_catalog ?? [];
  const preferencesWritable = state?.preferences_write?.available === true && state.config != null;
  const connection = state?.preferences_write?.connection;
  const dirty = Boolean(draft && JSON.stringify(draft) !== JSON.stringify(state?.config));
  const canEnableImages = preferencesWritable && !dirty && Boolean(connection) && state.image_tool?.can_enable === true;
  const canConfirmImages = canEnableImages && imageEnableReview?.version === state.config.version && imageEnableReview.connection === connection;
  const models = [...new Set([...routes, ...imageRows].map(row => row.model))];
  const modify = change => {
    setImageEnableReview(null);
    setDraft(current => ({ ...current, config: { ...current.config, ...change } }));
  };
  const admitted = routes.filter(row => enabled == null || enabled.includes(row.model));
  const selected = admitted.find(row => row.model === selection?.model && row.group === selection?.group && row.protocol === selection?.protocol);
  const selectableModels = [...new Set(admitted.map(row => row.model))];
  const selectableGroups = [...new Set(admitted.filter(row => row.model === selected?.model).map(row => row.group))];
  const selectableProtocols = admitted.filter(row => row.model === selected?.model && row.group === selected?.group);
  const choose = row => modify({ selection: row ? { model: row.model, group: row.group, protocol: row.protocol, reasoning: null } : null });
  const select = (key, value, items, onChange, none) => h('label', { className: 'ast-field' }, t(key),
    h('select', { value, disabled: busy || !items.length, onChange: e => onChange(e.target.value) },
      none ? h('option', { value: '' }, t('noSelection')) : null,
      items.map(item => h('option', { key: item, value: item }, item))));

  const allRoutingGroups = [...new Set([
    ...routes.map(r => r.group),
    ...Object.values(state?.routing?.authorization?.model_groups ?? {}).flat(),
  ])];
  const activeRoutingGroups = routingGroups.split(',').map(v => v.trim()).filter(Boolean);
  const toggleRoutingGroup = group => {
    if (routingMode === 'fixed') { setRoutingGroups(group); return; }
    const next = activeRoutingGroups.includes(group)
      ? activeRoutingGroups.filter(g => g !== group)
      : [...activeRoutingGroups, group];
    setRoutingGroups(next.join(', '));
  };

  const loadRouting = () => {
    const policy = state.routing?.policy;
    setRoutingMode(policy?.mode ?? 'fixed');
    setRoutingGroups((policy?.groups ?? []).join(', '));
    setRoutingCustom(JSON.stringify(policy?.model_groups ?? {}, null, 2));
    setRoutingCeiling(String(policy?.max_group_ratio ?? state.routing?.authorization?.max_group_ratio ?? 1));
    setRoutingRpm(String(policy?.max_requests_per_minute ?? 30));
  };
  const saveRouting = () => {
    try {
      const groups = routingMode === 'custom' ? [] : routingGroups.split(',').map(value => value.trim()).filter(Boolean);
      const policy = {
        version: state.routing.version, mode: routingMode, groups,
        model_groups: routingMode === 'custom' ? JSON.parse(routingCustom) : {},
        max_group_ratio: Number(routingCeiling), max_requests_per_minute: Number(routingRpm),
        auto_failover: routingMode !== 'fixed', include_future_models: false,
      };
      run('routing', policy, 'PUT');
    } catch { setError('INVALID_JSON'); }
  };

  const copyUserCode = async code => {
    try {
      await globalThis.navigator?.clipboard?.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch { /* Clipboard unavailable in headless/restricted environment. */ }
  };

  if (view === 'summary') return h('span', null, t('summary'));

  const bal = formatQuota(state?.account?.balance, state?.account?.quota_per_unit, t('unknown'));
  const spent = formatQuota(state?.account?.usage?.spent, state?.account?.quota_per_unit, t('unknown'));

  return h('div', { className: 'dsh-astelume', 'aria-busy': busy }, h('style', null, css),
    // Card 1: Connection & Device Scopes
    h('section', { className: 'ast-card' },
      h('div', { className: 'ast-card-hdr' },
        h('div', { className: 'ast-row' },
          h('span', { className: `ast-badge ${state?.connected ? 'ast-badge-ok' : ''}` }, t(state?.connected ? 'connected' : 'disconnected')),
          state?.connected && state.backend_mode && state.backend_mode !== 'unknown'
            ? h('span', { className: 'ast-badge' }, t(state.backend_mode === 'legacy' ? 'backendLegacy' : 'backendScoped'))
            : null),
        h('div', { className: 'ast-row' },
          button('localStatus', () => run('status', undefined, 'GET')),
          button('refresh', () => run('refresh')),
          button('site', () => run('site')))),
      !state ? muted('loading') : null,
      state && !state.connected && !state.pending ? h('div', { style: { display: 'grid', gap: '10px' } },
        h('fieldset', { disabled: busy }, h('legend', null, t('scopes')),
          [['inference', 'scopeInference'], ['account:read', 'scopeAccount'], ['catalog:read', 'scopeCatalog'], ['media', 'scopeMedia'], ['routing:write', 'scopeRouting']].map(([scope, label]) =>
            h('label', { key: scope },
              h('input', { type: 'checkbox', checked: requestedScopes.includes(scope), onChange: e => setRequestedScopes(current => e.target.checked ? [...current, scope] : current.filter(value => value !== scope)) }),
              t(label)))),
        h('div', { className: 'ast-row' }, button('connect', () => run('start', { scopes: requestedScopes }), busy || !requestedScopes.length))) : null,
      state?.pending ? h('div', { style: { display: 'grid', gap: '10px' } },
        h('p', null, t('pending')),
        h('div', { className: 'ast-code-box' },
          h('code', { className: 'ast-code' }, state.pending.user_code),
          button(copied ? 'copied' : 'copyCode', () => copyUserCode(state.pending.user_code), false)),
        h('p', null, `${t('expires')}: ${new Date(state.pending.expires_at).toLocaleString()}`),
        muted('pendingNote'),
        state.pending.requested_scopes ? h('p', { className: 'ast-muted' }, `${t('requestedScopes')}: ${state.pending.requested_scopes.join(', ')}`) : null,
        h('div', { className: 'ast-row' }, button('authorize', () => run('open')), button('cancel', () => run('cancel')))) : null,
      state?.failure ? h('div', { role: 'alert', className: 'ast-alert' }, `${t('pollFailure')}: ${state.failure}`) : null,
      state?.connected ? h('div', { style: { display: 'grid', gap: '10px' } },
        localReset ? h('div', { className: 'ast-alert', role: 'group', 'aria-label': t('localResetConfirm') }, muted('localResetNote'),
          h('label', null, h('input', { type: 'checkbox', checked: acknowledgeUnknown, disabled: busy, onChange: e => setAcknowledgeUnknown(e.target.checked) }), t('localResetAck')),
          h('div', { className: 'ast-row' }, button('localResetConfirm', () => run('local-reset/confirm', { confirmation: localReset.confirmation, acknowledge_revocation_unknown: acknowledgeUnknown }), busy || !acknowledgeUnknown),
            button('localResetKeep', () => run('local-reset/cancel', { confirmation: localReset.confirmation }))))
          : h('div', { className: 'ast-row' },
            !confirmRevoke ? button('revoke', () => setConfirmRevoke(true))
              : h('div', { className: 'ast-alert', style: { width: '100%' } }, muted('revokeNote'),
                h('div', { className: 'ast-row' }, button('revokeConfirm', () => run('forget')), button('cancelConfirm', () => setConfirmRevoke(false)))),
            button('localDisconnect', () => run('local-reset/prepare')))) : null,
      error ? h('div', { role: 'alert', className: 'ast-alert' },
        h('p', null, t(`error_${Object.hasOwn(dictionaries.en, `error_${error}`) ? error : 'OTHER'}`)),
        h('small', null, `${t('code')}: ${error}`)) : null,
      notice ? h('p', { role: 'status', className: 'ast-notice' }, t(notice)) : null,
      state?.errors && Object.keys(state.errors).length ? h('div', { role: 'alert', className: 'ast-alert' },
        t('problems'),
        h('ul', null, Object.entries(state.errors).map(([key, value]) => h('li', { key }, `${key}: ${value}`)))) : null),

    state?.connected ? h(React.Fragment, null,
      // Card 2: Account & Usage
      h('section', { className: 'ast-card' },
        h('div', { className: 'ast-card-hdr' },
          h('h3', null, t('account')),
          h('div', { className: 'ast-row' }, button('recharge', () => run('recharge')), button('invitations', () => run('invitations')))),
        h('div', { className: 'ast-stat-grid' },
          h('div', { className: 'ast-stat' },
            h('span', { className: 'ast-stat-lbl' }, t('account')),
            h('span', { className: 'ast-stat-val' }, state.account?.display_name ?? t('unknown')),
            h('span', { className: 'ast-stat-sub' }, `${t('group')}: ${state.account?.group ?? t('unknown')}`)),
          h('div', { className: 'ast-stat' },
            h('span', { className: 'ast-stat-lbl' }, t('balance')),
            h('span', { className: 'ast-stat-val' }, bal.primary),
            bal.native ? h('span', { className: 'ast-stat-sub' }, bal.native) : null),
          h('div', { className: 'ast-stat' },
            h('span', { className: 'ast-stat-lbl' }, t('spent')),
            h('span', { className: 'ast-stat-val' }, spent.primary),
            h('span', { className: 'ast-stat-sub' }, `${t('tokens')}: ${state.account?.usage?.tokens ?? t('unknown')}`)),
          h('div', { className: 'ast-stat' },
            h('span', { className: 'ast-stat-lbl' }, t('grantedScopes')),
            h('span', { className: 'ast-stat-val', style: { fontSize: '13px' } }, state.grant?.scopes.join(', ') ?? t('unknown')),
            h('span', { className: 'ast-stat-sub' }, `${t('expiresAt')}: ${state.grant?.expires_at ? new Date(state.grant.expires_at * 1000).toLocaleString() : t('unknown')}`))),
        state.account?.usage?.period ? h('small', { className: 'ast-muted' }, `${t('period')}: ${state.account.usage.period}`) : null,
        muted('reward')),

      // Card 3: Models & Preferences
      h('section', { className: 'ast-card' },
        h('div', { className: 'ast-card-hdr' },
          h('h3', null, t('models')),
          draft ? h('span', { className: `ast-badge ${dirty ? 'ast-badge-warn' : ''}` }, `${t('version')}: ${draft.version}${dirty ? ` · ${t('draft')}` : ''}`) : null),
        muted('catalogNote'),
        !routes.length ? muted('noRoutes') : null,
        draft ? h(React.Fragment, null,
          h('label', null, h('input', { type: 'checkbox', checked: enabled !== null, disabled: busy, onChange: e => modify({ enabled_models: e.target.checked ? [...models] : null }) }), t('whitelist')),
          enabled !== null ? h(React.Fragment, null,
            h('div', { className: 'ast-row' },
              h('input', { type: 'search', 'aria-label': t('modelFilter'), placeholder: t('modelFilter'), value: filter, onChange: e => setFilter(e.target.value), style: { flex: 1, minWidth: '140px' } }),
              button('selectAll', () => modify({ enabled_models: [...models] }), busy),
              button('clearAll', () => modify({ enabled_models: [], selection: null }), busy)),
            h('div', { className: 'ast-list' },
              models.filter(name => name.toLowerCase().includes(filter.toLowerCase())).map(name =>
                h('label', { key: name },
                  h('input', { type: 'checkbox', checked: enabled.includes(name), disabled: busy, onChange: e => modify({ enabled_models: e.target.checked ? [...enabled, name] : enabled.filter(x => x !== name), ...(selection?.model === name && !e.target.checked ? { selection: null } : {}) }) }),
                  name)))) : muted('all'),
          select('model', selected?.model ?? '', selectableModels, model => choose(admitted.find(row => row.model === model)), true),
          selection && !selected ? button('clearUnavailableSelection', () => { if (preferencesWritable) choose(null); }, busy || !preferencesWritable) : null,
          select('group', selected?.group ?? '', selectableGroups, group => choose(admitted.find(row => row.model === selected?.model && row.group === group && row.protocol === selected?.protocol) ?? admitted.find(row => row.model === selected?.model && row.group === group)), false),
          select('protocol', selected?.protocol ?? '', [...new Set(selectableProtocols.map(row => row.protocol))], protocol => choose(selectableProtocols.find(row => row.protocol === protocol)), false),
          h('label', { className: 'ast-field' }, t('reasoning'),
            h('select', { value: selection?.reasoning ?? '', disabled: busy || !selected?.reasoning.length, onChange: e => modify({ selection: { ...selection, reasoning: e.target.value || null } }) },
              h('option', { value: '' }, t('defaultReasoning')),
              (selected?.reasoning ?? []).map(level => h('option', { key: level, value: level }, level)))),
          muted('selectionNote'),
          h('div', { className: 'ast-row' },
            button('save', () => { if (preferencesWritable && dirty) run('config', { ...draft, connection }, 'PUT'); }, busy || !dirty || !preferencesWritable),
            button('reset', () => { setImageEnableReview(null); setDraft(state.config); }, busy || !dirty))) : null),

      // Card 4: Routing Policy
      h('section', { className: 'ast-card' },
        h('div', { className: 'ast-card-hdr' },
          h('h3', null, t('routing')),
          state.routing?.legacy ? h('span', { className: 'ast-badge' }, t('legacy')) : null),
        muted('routingFields'),
        muted('legacyReset'),
        muted('policyNote'),
        state.routing_write?.available ? h('div', { style: { display: 'grid', gap: '10px' } },
          h('div', { className: 'ast-row' }, button('loadRouting', loadRouting)),
          h('label', { className: 'ast-field' }, t('routingMode'),
            h('select', { value: routingMode, disabled: busy, onChange: e => setRoutingMode(e.target.value) },
              ['fixed', 'auto', 'custom'].map(mode => h('option', { key: mode, value: mode }, t(mode))))),
          routingMode === 'custom'
            ? h('label', { className: 'ast-field' }, t('customGroups'), h('textarea', { value: routingCustom, disabled: busy, onChange: e => setRoutingCustom(e.target.value) }))
            : h('div', { style: { display: 'grid', gap: '8px' } },
                allRoutingGroups.length ? h('div', { style: { display: 'grid', gap: '4px' } },
                  h('small', { className: 'ast-muted' }, t('routingGroupsSelect')),
                  h('div', { className: 'ast-chips' }, allRoutingGroups.map(g =>
                    h('button', { key: g, type: 'button', disabled: busy, className: `ast-chip ${activeRoutingGroups.includes(g) ? 'ast-chip-active' : ''}`, onClick: () => toggleRoutingGroup(g) }, g)))) : null,
                h('label', { className: 'ast-field' }, t('groups'), h('input', { value: routingGroups, disabled: busy, onChange: e => setRoutingGroups(e.target.value) }))),
          h('div', { className: 'ast-stat-grid' },
            h('label', { className: 'ast-field' }, t('ceiling'), h('input', { type: 'number', min: 0, max: state.routing.authorization.max_group_ratio, step: 'any', value: routingCeiling, disabled: busy, onChange: e => setRoutingCeiling(e.target.value) })),
            h('label', { className: 'ast-field' }, t('rpm'), h('input', { type: 'number', min: 1, max: 10000, value: routingRpm, disabled: busy, onChange: e => setRoutingRpm(e.target.value) }))),
          h('div', { className: 'ast-row' }, button('routingWrite', saveRouting)),
          muted('routingWriteNote')) : muted('routingRejected')),

      // Card 5: Image Generation & Edits
      h('section', { className: 'ast-card' },
        h('div', { className: 'ast-card-hdr' },
          h('h3', null, t('media')),
          h('span', { className: `ast-badge ${state.config?.config.image_generation ? 'ast-badge-ok' : ''}` },
            t(state.config?.config.image_generation ? 'imageEnabled' : 'imageDisabled'))),
        muted('mediaNote'),
        !preferencesWritable ? muted(state.preferences_write?.reason === 'CATALOG_SCOPE_REQUIRED' ? 'imagePreferencesScope' : 'imagePreferencesUnavailable') : null,
        dirty && !state.config?.config.image_generation ? muted('imagePreferencesDraft') : null,
        state.config?.config.image_generation ? button('imageDisabled', () => {
          if (preferencesWritable) run('config', { version: state.config.version, connection, config: { ...state.config.config, image_generation: false } }, 'PUT');
        }, busy || !preferencesWritable) : !imageEnableReview ? button('enableImages', () => {
          if (canEnableImages) run('image-enable/prepare', { ...draft, connection });
        }, busy || !canEnableImages) : null,
        imageEnableReview ? h('div', { className: 'ast-notice', role: 'group', 'aria-label': t('enableImages') }, muted('enableImagesNote'),
          canConfirmImages ? h('p', null, `${t('version')}: ${imageEnableReview.version} · ${enabled === null ? t('all') : `${t('whitelist')}: ${enabled.join(', ')}`}`) : muted('imageReviewStale'),
          h('div', { className: 'ast-row' },
            button('enableImagesConfirm', () => {
              if (canConfirmImages) run('config', { version: imageEnableReview.version, connection: imageEnableReview.connection,
                config: { ...state.config.config, image_generation: true }, confirmation: imageEnableReview.confirmation }, 'PUT');
            }, busy || !canConfirmImages),
            button('cancelEnableImages', () => run('image-enable/cancel')))) : null,
        h('h4', null, t('imageCatalog')), muted('imageCatalogNote'),
        imageRows.length ? h('div', { className: 'ast-list', 'aria-label': t('imageCatalog') }, imageRows.map(row => h('div', { key: row.id },
          h('strong', null, `${row.model} · ${row.group} · ${row.mode}`),
          h('p', { className: 'ast-muted' }, `${row.sizes.join(', ')} · ${t('imageQuality')}: ${row.qualities.join(', ') || t('nativeDefault')} · ${t('imageCount')}: ${row.counts.join(', ')} · ${t('imageReference')}: ${row.max_reference_images} · ${t('imageMask')}: ${row.supports_mask ? '✓' : '—'}`),
          h('p', { className: 'ast-muted' }, `${t('price')}: ${row.pricing_mode} · ${row.max_quota ?? t('unknown')} SITE_QUOTA · ${row.pricing_source}`)))) : muted('imageUnavailable'),
        muted('imageUse')),

      // Card 6: Advanced Diagnostics
      h('section', { className: 'ast-card' },
        h('details', null, h('summary', null, t('diagnostics')),
          h('div', { style: { display: 'grid', gap: '12px', marginTop: '12px' } },
            h('h4', null, t('evidence')),
            h('div', { style: { overflowX: 'auto' } }, h('table', null,
              h('thead', null, h('tr', null, ['model', 'group', 'protocol', 'ratio', 'evidence'].map(key => h('th', { key }, t(key))))),
              h('tbody', null, routes.map(row => h('tr', { key: row.id }, [row.model, row.group, row.protocol, row.ratio ?? t('unknown'), row.protocol_evidence].map((value, i) => h('td', { key: i }, value))))))),
            h('h4', null, t('routing')),
            h('pre', null, JSON.stringify(state.routing, null, 2)),
            h('label', { className: 'ast-field' }, t('proposal'), h('textarea', { value: proposal, onChange: e => setProposal(e.target.value), spellCheck: false, disabled: busy })),
            h('div', { className: 'ast-row' },
              button('validateProposal', () => { try { run('routing-proposal', JSON.parse(proposal)); } catch { setError('INVALID_JSON'); } }, busy || !proposal),
              button('routingWrite', () => { try { run('routing', JSON.parse(proposal), 'PUT'); } catch { setError('INVALID_JSON'); } }, busy || !proposal || !state.routing_write?.available)),
            proposalResult ? h('pre', null, JSON.stringify(proposalResult, null, 2)) : null,
            state.image_attempts?.length ? h('div', null,
              h('h4', null, t('imageAttempts')),
              h('pre', null, JSON.stringify(state.image_attempts, null, 2))) : null))),
    ) : h('section', { className: 'ast-card' }, h('h3', null, t('media')), muted('mediaNote')),
    state?.updated_at ? h('small', { className: 'ast-muted' }, `${t('updated')}: ${state.updated_at}`) : null);
}
