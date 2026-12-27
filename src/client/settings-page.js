import React from 'react';
import { dictionaries } from './i18n.js';
import { css } from './styles.js';
import { broadcastStatus, createPrism } from './surface.js';
import { describeCapability, healthIndicator, modelFamilies, usageChart } from './settings-view.js';
import { routingEditor } from './routing-editor.js';
import { formatQuota, lowBalance, request, routeHealth } from './api.js';

const PagePrism = createPrism(React);
const mediaKinds = ['image', 'video', 'audio'];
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
  const keyInput = React.useRef(null);
  const [hasKey, setHasKey] = React.useState(false);
  const clearKey = () => { if (keyInput.current) keyInput.current.value = ''; setHasKey(false); };
  const [draft, setDraft] = React.useState(null);
  const [filter, setFilter] = React.useState('');
  const [range, setRange] = React.useState('day');
  const [usage, setUsage] = React.useState(null);
  const [refreshIndex, setRefreshIndex] = React.useState(0);
  const [capability, setCapability] = React.useState('all');
  const [focused, setFocused] = React.useState(null);
  const [proposal, setProposal] = React.useState(null);
  const [proposalResult, setProposalResult] = React.useState(null);
  const [routing, setRouting] = React.useState(null);
  const [threshold, setThreshold] = React.useState(null);
  const [release, setRelease] = React.useState(null);
  const [review, setReview] = React.useState(null);
  const reviewToken = React.useRef(null);
  const endReview = React.useCallback(() => { reviewToken.current = null; setReview(null); }, []);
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
    broadcastStatus(value);
    endReview();
    if (value.routing?.version !== previous?.routing?.version) setProposalResult(null);
    if (previous?.base_url !== value.base_url || value.connected || value.pending) {
      setEndpoint(value.base_url ?? ''); clearKey();
    }
    if (!previous?.connected || !value.connected || value.auth_mode !== previous.auth_mode ||
        value.preferences_write?.connection !== previous.preferences_write?.connection ||
        value.grant?.device_id !== previous.grant?.device_id) {
      setConfirmRevoke(false); setLocalReset(null); setAcknowledgeUnknown(false);
      setDraft(null); setFilter(''); setUsage(null); setRange('day'); setCapability('all');
      setProposal(null); setProposalResult(null); setRouting(null); setThreshold(null);
    }
    if (previous?.pending?.user_code !== value.pending?.user_code) setCopied(null);
    if (previous?.pending && !value.pending) setNotice(null);
    setState(value);
  }, [endReview]);

  React.useEffect(() => {
    if (!review) return;
    const timer = setTimeout(() => { endReview(); setError('MEDIA_ENABLE_CONFIRMATION_REQUIRED'); },
      Math.max(0, review.expires_at - Date.now()));
    return () => clearTimeout(timer);
  }, [review, endReview]);

  React.useEffect(() => {
    if (view === 'summary') return;
    const controller = new AbortController(); lifetime.current = controller;
    request('status', 'GET', undefined, controller.signal).then(next => {
      if (!controller.signal.aborted) adopt(next);
    }).catch(e => { if (!controller.signal.aborted) setError(safeCode(e.message)); });
    return () => { controller.abort(); lifetime.current = null; reviewToken.current = null; };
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
    setUsage(null); setFocused(null);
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
    if (action === 'update-check') setRelease(null);
    if (review || action === 'media-enable/prepare') endReview();
    if (action === 'api-key' || action === 'start' || action === 'endpoint') clearKey();
    try {
      const result = await request(action, method, body, signal);
      if (signal.aborted) return;
      if (action === 'media-enable/prepare') {
        if (result.kind !== body.kind || result.connection !== body.connection || result.version !== body.version ||
            result.snapshot !== body.snapshot || typeof result.confirmation !== 'string' || !result.confirmation ||
            !Number.isSafeInteger(result.expires_at) || result.expires_at <= Date.now()) throw new Error('MEDIA_ENABLE_CONFIRMATION_REQUIRED');
        const prepared = { ...body, expires_at: result.expires_at };
        reviewToken.current = { review: prepared, confirmation: result.confirmation };
        setReview(prepared);
      } else if (action === 'media-enable/cancel') {
        endReview();
      } else if (action === 'update-check') {
        const validVersion = value => typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value);
        if (!validVersion(result?.current) || !validVersion(result.version) || typeof result.available !== 'boolean' ||
            !/^[a-f0-9]{64}$/i.test(result.sha256) ||
            result.github !== `dsh plugin --profile web add github:Manhin174/dsh-astelume#v${result.version}` ||
            result.tgz !== `dsh plugin --profile web add https://astelume.cc.cd/astelume/dsh-astelume-${result.version}.tgz`) throw new Error('INVALID_RELEASE');
        setRelease(result);
      } else if (action === 'routing-proposal') {
        setProposalResult(result); setNotice('proposalReady');
      } else if (action === 'routing') {
        setNotice('routingSaved'); setProposalResult(null); setProposal(null); setRouting(null);
        const next = await request('refresh', 'POST', {}, signal);
        if (!signal.aborted) adopt(next);
      } else if (action === 'local-reset/prepare') {
        setLocalReset(result); setAcknowledgeUnknown(false); setConfirmRevoke(false);
      } else if (action === 'local-reset/cancel') {
        setLocalReset(null); setAcknowledgeUnknown(false);
      } else if (action === 'open') {
        setNotice(null);
      } else if (!['site', 'recharge', 'invitations', 'workbench', 'downloads'].includes(action)) {
        adopt(result);
        if (action === 'start' && result.browser_opened === false) setNotice('browserFallback');
        if (action === 'refresh') setRefreshIndex(index => index + 1);
        if (action === 'local-reset/confirm') setNotice('localResetDone');
        if (action === 'whitelist') setDraft(null);
        if (action === 'advanced' && body.low_balance_usd !== undefined) setThreshold(null);
        if (['whitelist', 'media-settings', 'advanced', 'endpoint'].includes(action)) setNotice('saved');
      }
    } catch (e) {
      if (signal.aborted) return;
      setError(safeCode(e.message));
      if (action === 'forget') setConfirmRevoke(false);
      if (action === 'local-reset/confirm') { setLocalReset(null); setAcknowledgeUnknown(false); }
      if (action === 'whitelist') setDraft({ models: body.enabled_models });
      if (action === 'routing' || action === 'routing-proposal') setProposalResult(null);
      if (['whitelist', 'media-settings', 'media-enable/prepare', 'advanced', 'routing', 'api-key', 'endpoint'].includes(action)) {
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
      if (lastStatus.current?.pending?.user_code === pending?.user_code) setCopied(kind);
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
        h('div', { className: 'ast-stat-grid ast-usage' }, stat('spent', spent.primary, spent.native),
          stat('tokens', count(tokens), `${t('input')}: ${count(totals.prompt_tokens)} · ${t('output')}: ${count(totals.completion_tokens)}`),
          stat('requests', count(totals.requests))),
        usageChart(h, t, usage, focused, setFocused),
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
        h('details', { onToggle: e => { if (!e.currentTarget.open) clearKey(); } }, h('summary', null, t('useKey')),
          stack(muted('keyLimits'), h('code', { className: 'ast-url' }, state.base_url),
            h('label', { className: 'ast-field' }, t('keyLabel'), h('input', {
              type: 'password', ref: keyInput, autoComplete: 'off', spellCheck: false, disabled: busy,
              onChange: e => setHasKey(Boolean(e.target.value.trim())),
            })), row(button('saveKey', () => !changed && keyInput.current?.value.trim() && run('api-key', {
              api_key: keyInput.current.value.trim(), base_url: state.base_url,
            }, 'PUT'), busy || changed || !hasKey)), muted('envNote'))));
    }
    const balance = money(state.account?.balance, state.account?.quota_per_unit);
    const low = !state.errors?.account && lowBalance(state.account, state.advanced?.low_balance_usd);
    return stack(row(h('strong', null, device ? state.account?.display_name ?? t('unknown') : t('keyLabel')),
      h('span', { className: 'ast-badge' }, t(`mode_${mode}`)),
      device && state.account?.group && h('span', { className: 'ast-muted' }, state.account.group)),
      device ? h('div', { className: 'ast-balance' },
        stat('balance', state.errors?.account ? t('unknown') : balance.primary, state.errors?.account ? null : balance.native),
        row(button('recharge', () => run('recharge'), busy, { className: 'ast-main' }),
          button('invitations', () => run('invitations')))) : muted('keyLimits'),
      low && h('p', { className: 'ast-low', role: 'status' }, `${t('lowBalance')} $${state.advanced?.low_balance_usd ?? 1}`),
      row(button('workbench', () => run('workbench')), button('downloads', () => run('downloads'))),
      device && muted('reward'), disconnect(), device && usageOverview());
  }

  const routes = state?.catalog ?? [];
  const mediaRows = device ? state.media_catalog ?? (state.image_catalog ?? []).map(item => ({ ...item, kind: 'image' })) : [];
  const config = state?.config?.config;
  const writable = Boolean(state?.connected && connection && state.preferences_write?.available && config && Number.isSafeInteger(state.config.version));
  const revision = { version: state?.config?.version, connection };
  const families = React.useMemo(() => modelFamilies(routes, mediaRows, state), [state]);
  const models = React.useMemo(() => [...families.values()].flat().map(item => item.id), [families]);

  function whitelist() {
    const enabled = draft ? draft.models : config?.enabled_models;
    const selected = models.filter(name => selectedBy(enabled, name));
    const query = filter.trim().toLowerCase();
    const results = [...families].map(([vendor, members]) => [vendor, members.filter(item =>
      (capability === 'all' || item.flags.has(capability)) &&
      (item.id.toLowerCase().includes(query) || vendor.toLowerCase().includes(query)))])
      .filter(([, members]) => members.length);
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
      h('div', { className: 'ast-chips', role: 'group', 'aria-label': t('capabilityFilter') },
        ['all', 'vision', 'reasoning', ...mediaKinds].map(feature => button(`filter_${feature}`, () => setCapability(feature), false,
          { key: feature, className: 'ast-chip', 'aria-pressed': capability === feature }))),
      results.length ? h('div', { className: 'ast-families' }, results.map(([vendor, members]) => {
        const name = vendor === 'other' ? t('other') : vendor;
        const ids = new Set(members.map(item => item.id));
        const count = members.filter(item => selectedBy(enabled, item.id)).length;
        const all = count === members.length;
        const change = () => save(models.filter(id => ids.has(id) ? !all : selectedBy(enabled, id)));
        return h('details', { key: vendor, open: true, className: 'ast-family' },
          h('summary', null, name, h('span', { className: 'ast-badge' }, `${count} / ${members.length}`)),
          h('div', { className: 'ast-vendor-links' },
            button(all ? 'clearShown' : 'selectShown', change, busy || !writable,
              { 'aria-label': `${name} · ${t(all ? 'clearShown' : 'selectShown')}` })),
          h('div', { className: 'ast-list' }, members.map(item =>
            h('label', { key: item.id },
              h('input', { type: 'checkbox', checked: selectedBy(enabled, item.id), disabled: busy || !writable,
                onChange: e => save(checkedList(models, enabled, item.id, e.target.checked)) }),
              h('span', { className: 'ast-stretch' }, item.id),
              h('span', { className: 'ast-flags' },
                [...item.flags].map(feature => h('small', { key: feature }, t(`filter_${feature}`))),
                [...item.health].map(([group, health]) => healthIndicator(h, t, group, health)))))));
      })) : muted(models.length ? 'pickerNoMatch' : 'noRoutes'),
      staleSelection && !draft && row(button('clearUnavailableSelection', () => save(enabled === null ? null : selected), busy || !writable)));
  }

  function mediaCard(kind) {
    const tool = state[`${kind}_tool`];
    const offers = mediaRows.filter(item => item.kind === kind);
    const permitted = offers.filter(item => selectedBy(config?.enabled_models, item.model));
    const ids = permitted.map(item => item.id);
    const choices = state[`${kind}_models`];
    const selected = choices == null ? null : ids.filter(id => choices.includes(id));
    const hasChoice = Boolean((selected ?? ids).length);
    const enabled = config?.[`${kind}_generation`] === true;
    const allowed = writable && !draft && tool?.authorized === true;
    const canSwitch = enabled ? writable : allowed && hasChoice && tool.can_enable === true && Boolean(tool.snapshot);
    const details = { kind, ...revision, snapshot: tool?.snapshot };
    const reviewing = review?.kind === kind;
    const trusted = event => event?.isTrusted === true;
    const toggle = event => {
      if (busy || review || !trusted(event) || !canSwitch || event.target.checked === enabled) return;
      if (!enabled) return run('media-enable/prepare', { ...details, models: selected });
      return run('media-settings', { ...details, enabled: false, models: selected }, 'PUT');
    };
    const choose = (id, event) => {
      if (busy || review || !trusted(event) || !allowed) return;
      const models = checkedList(ids, selected, id, event.target.checked);
      return run('media-settings', { ...details, enabled: enabled && hasChoice && models.length > 0, models }, 'PUT');
    };
    const confirm = event => {
      if (busy || !trusted(event) || !reviewing || !canSwitch || enabled ||
          reviewToken.current?.review !== review || review.expires_at <= Date.now() || review.version !== revision.version ||
          review.connection !== connection || review.snapshot !== tool?.snapshot) return;
      return run('media-settings', { ...details, enabled: true, models: review.models,
        confirmation: reviewToken.current.confirmation }, 'PUT');
    };
    const description = item => {
      const amount = money(item.max_quota, state.account?.quota_per_unit);
      if (item.max_quota == null) return t('priceUnknown');
      return `≤ ${amount.primary}${amount.native ? ` · ${amount.native}` : ''}`;
    };
    return h('section', { key: kind, className: 'ast-media', 'data-kind': kind },
      h('div', { className: 'ast-card-hdr' }, h('h4', null, t(`media_${kind}`)),
        h('label', { className: 'ast-control' },
          h('input', { type: 'checkbox', role: 'switch', 'aria-label': t(`enable_${kind}`), checked: enabled,
            disabled: busy || Boolean(review) || !canSwitch, onChange: toggle }), t(enabled ? 'enabled' : 'disabled'))),
      row(h('span', { className: `ast-badge ${tool?.available ? 'ast-badge-ok' : ''}` },
        t(tool?.available ? 'toolReady' : tool?.authorized ? 'authorized' : 'unauthorized')),
      h('small', null, `${selected?.length ?? ids.length} / ${offers.length}`)),
      reviewing && h('div', { className: 'ast-review ast-stack', role: 'group', 'aria-label': t('review') },
        h('strong', null, t(`confirm_${kind}`)), muted('paidNote'),
        h('ul', null, permitted.filter(item => selectedBy(review.models, item.id)).map(item =>
          h('li', { key: item.id }, `${item.model} · ${item.group} · ${item.mode} · ${description(item)}`))),
        row(button(`confirm_${kind}`, confirm, busy || !canSwitch, { className: 'ast-main' }),
          button('cancelReview', () => reviewToken.current?.review === review &&
            run('media-enable/cancel', { confirmation: reviewToken.current.confirmation })))),
      permitted.length > 0 && !hasChoice && muted('selectOffer'),
      permitted.length ? h('div', { className: 'ast-list', 'aria-label': t(`media_${kind}`) },
        permitted.map(item => h('label', { key: item.id },
          h('input', { type: 'checkbox', checked: selectedBy(selected, item.id), value: item.id,
            disabled: busy || Boolean(review) || !allowed, onChange: e => choose(item.id, e) }),
          h('span', { className: 'ast-offer' },
            h('strong', null, [item.model, item.group, item.mode].filter(Boolean).join(' · ')),
            h('small', { className: 'ast-price' }, description(item)),
            h('small', { className: 'ast-muted' }, describeCapability(item, t))))))
        : muted(offers.length ? 'allowModel' : 'noCapability'));
  }

  function media() {
    return h('section', { className: 'ast-card' }, heading('media'), muted('mediaNote'), muted('priceNote'),
      !writable && muted(state.preferences_write?.reason === 'CATALOG_SCOPE_REQUIRED' ? 'imagePreferencesScope' : 'imagePreferencesUnavailable'),
      draft && muted('imagePreferencesDraft'),
      h('div', { className: 'ast-media-grid' }, mediaKinds.map(mediaCard)));
  }

  function costControls() {
    const value = state.advanced;
    const blocked = busy || !connection || !value;
    const save = fields => !blocked && run('advanced', { connection, ...fields }, 'PUT');
    const toggle = name => h('label', { className: 'ast-control' },
      h('input', { type: 'checkbox', role: 'switch', checked: value?.[name] !== false, disabled: blocked,
        onChange: e => save({ [name]: e.target.checked }) }), t(name));
    const limit = threshold ?? value?.low_balance_usd ?? 1;
    return h('div', { className: 'ast-block ast-stack' }, h('h4', null, t('savings')),
      toggle('anthropic_cache'), muted('cacheNote'), toggle('auxiliary_economy'), muted('economyNote'),
      device && row(h('label', { className: 'ast-field' }, t('threshold'),
        h('input', { type: 'number', value: limit, disabled: blocked, min: 0, max: 1000000, step: 'any',
          onChange: e => setThreshold(e.target.value) })),
      button('saveThreshold', () => save({ low_balance_usd: Number(limit) }), blocked || threshold === null ||
        limit === '' || !Number.isFinite(Number(limit)) || Number(limit) < 0 || Number(limit) > 1000000)),
      device && muted('thresholdNote'));
  }

  function updates() {
    return h('div', { className: 'ast-block ast-stack' }, heading('updates', button('checkUpdate', () => run('update-check'))),
      muted('updateNote'), release && h('div', { className: 'ast-stack', role: 'status' },
        h('p', null, `${t(release.available ? 'updateAvailable' : 'upToDate')} · v${release.current} → v${release.version}`),
        h('code', { className: 'ast-url' }, `SHA-256 ${release.sha256}`),
        release.available && ['github', 'tgz'].map(key => h('div', { key, className: 'ast-code-box' },
          h('code', { className: 'ast-url ast-stretch' }, release[key]),
          button(copied === key ? 'copied' : `copy_${key}`, () => copy(key, release[key]))))));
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
        h('thead', null, h('tr', null, ['model', 'group', 'protocol', 'ratio', 'health', 'evidence'].map(key => h('th', { key }, t(key))))),
        h('tbody', null, routes.map(item => h('tr', { key: item.id }, [item.model, item.group, item.protocol, item.ratio ?? t('unknown'), healthIndicator(h, t, item.group, routeHealth(state, item.model, item.group)) ?? '—', item.protocol_evidence]
          .map((value, i) => h('td', { key: i }, value))))))),
      device && mediaRows.length > 0 && stack(muted('imageCatalogNote'), h('div', { className: 'ast-list' }, mediaRows.map(item =>
        h('div', { key: item.id }, h('strong', null, `${item.kind} · ${item.model} · ${item.group} · ${item.mode}`),
          h('p', { className: 'ast-muted' }, describeCapability(item, t)),
          h('p', { className: 'ast-muted' }, `${t('price')} · ${item.max_quota ?? t('unknown')} SITE_QUOTA · ${item.pricing_source ?? t('unknown')}`)))), muted('imageUse')),
      device && Boolean(state.media_attempts?.length ?? state.image_attempts?.length) &&
        stack(h('h4', null, t('imageAttempts')), h('pre', null, JSON.stringify((state.media_attempts ?? state.image_attempts)
          .map(({ kind, attempt_id, state, id }) => ({ kind, attempt_id, state, id })), null, 2)))));
  }

  function advanced() {
    const locked = Boolean(state.connected || pending);
    const changed = endpoint.trim() && endpoint.trim() !== state.base_url;
    return h('details', { className: 'ast-card ast-advanced' }, h('summary', null, t('advanced')), stack(
      state.connected && costControls(),
      device && routingEditor(h, t, { state, busy, run, setError, draft: routing, setDraft: setRouting, proposal, setProposal,
        result: proposalResult, clearResult: () => setProposalResult(null) }),
      updates(),
      h('label', { className: 'ast-field' }, t('endpoint'), h('input', { type: 'url', value: endpoint, disabled: busy || locked,
        autoComplete: 'off', spellCheck: false, onChange: e => { setEndpoint(e.target.value); clearKey(); } })),
      muted(locked ? 'endpointLocked' : 'endpointNote'),
      !locked && row(button('saveEndpoint', () => changed && run('endpoint', { base_url: endpoint.trim() }, 'PUT'), busy || !changed)),
      row(button('localStatus', () => run('status', undefined, 'GET')), button('site', () => run('site'))),
      pending?.requested_scopes && h('small', null, `${t('requestedScopes')}: ${pending.requested_scopes.join(', ')}`),
      state.connected && diagnostics()));
  }

  // A cursor moving across usage buckets should never rebuild the full model
  // table, media routes or policy editor on each pointer event.
  const modelList = React.useMemo(() => state?.connected && whitelist(),
    [state, t, busy, review, draft, filter, capability]);
  const mediaList = React.useMemo(() => device && media(), [state, t, busy, review, draft]);
  const controls = React.useMemo(() => state && advanced(),
    [state, t, busy, review, routing, proposal, proposalResult, threshold, release, copied, endpoint]);
  if (view === 'summary') return h('span', null, t('summary'));
  return h('div', { className: 'dsh-astelume', 'aria-busy': busy }, h('style', null, css),
    h('section', { className: 'ast-card ast-account' },
      h('div', { className: 'ast-card-hdr' }, row(h(PagePrism, { size: 34, active: Boolean(state?.connected) }),
        h('h3', null, t('title'))), row(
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
    modelList, mediaList, controls);
}
