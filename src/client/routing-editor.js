// Hold the revision the person actually edited. A background refresh must never
// silently rebase a policy with stale groups, model restrictions or price limits.
export function routingDraft(document) {
  const policy = document.policy;
  return {
    version: document.version,
    mode: policy?.mode ?? 'fixed',
    groups: policy?.groups ?? [],
    model_groups: policy?.model_groups ?? {},
    max_group_ratio: policy?.max_group_ratio ?? document.authorization?.max_group_ratio ?? 1,
    max_requests_per_minute: policy?.max_requests_per_minute ?? 30,
    auto_failover: policy?.auto_failover ?? policy?.mode !== 'fixed',
    include_future_models: false,
    ...(policy?.authorized_models ? { authorized_models: policy.authorized_models } : {}),
    ...(policy?.model_max_group_ratios ? { model_max_group_ratios: policy.model_max_group_ratios } : {}),
  };
}

export function routingEditor(h, t, { state, busy, run, setError, draft, setDraft, proposal, setProposal, result, clearResult }) {
  const document = state.routing;
  const auth = document?.authorization;
  const writable = Boolean(state.routing_write?.available && auth);
  const policy = draft ?? (document ? routingDraft(document) : null);
  const custom = policy?.mode === 'custom';
  const ceiling = auth?.max_group_ratio ?? 0;
  const stale = draft && draft.version !== document?.version;
  const selected = custom ? Object.keys(policy.model_groups) : policy?.authorized_models ?? auth?.models ?? [];
  const groups = custom ? [] : (auth?.model_groups[selected[0]] ?? []).filter(group =>
    selected.every(model => auth.model_groups[model]?.includes(group)));
  const disabled = Boolean(busy || stale);
  const body = policy && { ...policy, max_group_ratio: Number(policy.max_group_ratio),
    max_requests_per_minute: Number(policy.max_requests_per_minute),
    auto_failover: policy.mode === 'fixed' ? false : policy.auto_failover,
    ...(custom ? { authorized_models: selected } : {}) };
  const json = proposal ?? (body ? JSON.stringify(body, null, 2) : '');
  const update = value => { setDraft(value); setProposal(null); clearResult(); };
  const patch = fields => update({ ...policy, ...fields });
  const field = (label, ...content) => h('label', { className: 'ast-field' }, t(label), ...content);
  const button = (key, onClick, blocked = disabled, props = {}) =>
    h('button', { type: 'button', disabled: Boolean(blocked), onClick, ...props }, t(key));
  const muted = key => h('p', { className: 'ast-muted' }, t(key));
  const row = (...children) => h('div', { className: 'ast-row' }, ...children);
  const chooseMode = mode => {
    const next = { ...policy, mode, auto_failover: mode !== 'fixed' };
    if (mode === 'custom') {
      next.groups = [];
      next.model_groups = {};
    } else {
      next.groups = policy.groups.slice(0, mode === 'fixed' ? 1 : undefined);
      next.model_groups = {};
      delete next.model_max_group_ratios;
    }
    update(next);
  };
  function ordered(available, active, setGroups, label, fixed = false) {
    const toggle = group => setGroups(active.includes(group) ? active.filter(name => name !== group)
      : fixed ? [group] : [...active, group]);
    const move = (index, direction) => {
      const next = [...active];
      const target = index + direction;
      if (target < 0 || target >= active.length) return;
      [next[index], next[target]] = [next[target], next[index]];
      setGroups(next);
    };
    return h('div', { className: 'ast-stack', role: 'group', 'aria-label': label },
      available.length ? h('div', { className: 'ast-chips' }, available.map(group =>
        h('button', { type: 'button', key: group, className: 'ast-chip', disabled,
          'aria-pressed': active.includes(group), onClick: () => toggle(group) }, group))) : muted('noSharedGroups'),
      active.length > 0 && h('ol', { className: 'ast-order' }, active.map((group, index) =>
        h('li', { key: group }, h('span', { className: 'ast-step' }, index + 1), h('span', { className: 'ast-stretch' }, group),
          !fixed && button('up', () => move(index, -1), disabled || index === 0,
            { title: t('moveUp'), 'aria-label': `${t('moveUp')} ${group}` }),
          !fixed && button('down', () => move(index, 1), disabled || index === active.length - 1,
            { title: t('moveDown'), 'aria-label': `${t('moveDown')} ${group}` }),
          button('remove', () => toggle(group), disabled, { 'aria-label': `${t('remove')} ${group}` })))));
  }
  function rules() {
    const add = model => {
      if (!model || !auth.models.includes(model) || selected.includes(model)) return;
      patch({ model_groups: { ...policy.model_groups, [model]: [] } });
    };
    return h('div', { className: 'ast-stack' },
      field('addModelRule', h('select', { value: '', disabled: disabled || selected.length >= 1000, onChange: e => add(e.target.value) },
        h('option', { value: '' }, t('selectModelRule')),
        auth.models.filter(model => !selected.includes(model) && auth.model_groups[model]?.length).map(model =>
          h('option', { key: model, value: model }, model)))),
      selected.map(model => {
        const remove = () => {
          const model_groups = { ...policy.model_groups };
          const model_max_group_ratios = { ...policy.model_max_group_ratios };
          delete model_groups[model]; delete model_max_group_ratios[model];
          patch({ model_groups, model_max_group_ratios });
        };
        const ratio = Object.hasOwn(policy.model_max_group_ratios ?? {}, model) ? policy.model_max_group_ratios[model] : '';
        return h('fieldset', { key: model },
          h('legend', null, model),
          ordered(auth.model_groups[model] ?? [], policy.model_groups[model], value =>
            patch({ model_groups: { ...policy.model_groups, [model]: value } }), model),
          row(field('modelCeiling', h('input', { type: 'number', step: 'any', min: 0, max: ceiling,
            disabled, placeholder: t('inherit'), value: ratio, onChange: e => {
              const values = { ...policy.model_max_group_ratios };
              if (e.target.value === '') delete values[model];
              else values[model] = Number(e.target.value);
              patch({ model_max_group_ratios: values });
            } })), button('removeRule', remove)));
      }));
  }
  const valid = writable && policy.max_group_ratio !== '' && Number.isFinite(body.max_group_ratio) &&
    body.max_group_ratio >= 0 && body.max_group_ratio <= ceiling && Number.isSafeInteger(body.max_requests_per_minute) &&
    body.max_requests_per_minute >= 1 && body.max_requests_per_minute <= 10000 &&
    (custom ? selected.length > 0 && selected.every(model => policy.model_groups[model].length > 0 &&
      policy.model_groups[model].every(group => auth.model_groups[model]?.includes(group))) &&
      Object.values(policy.model_max_group_ratios ?? {}).every(value => Number.isFinite(value) && value >= 0 && value <= ceiling)
      : policy.groups.length > 0 && policy.groups.every(group => groups.includes(group)));
  const validate = () => {
    try {
      const parsed = JSON.parse(json);
      if (!parsed || parsed.version !== document?.version) return setError('VERSION_CONFLICT');
      return run('routing-proposal', parsed);
    } catch { setError('INVALID_JSON'); }
  };
  const canApply = writable && result?.body && result.applied === false && result.body.version === document.version;
  return h('details', { className: 'ast-block' }, h('summary', null, t('routing')),
    h('div', { className: 'ast-stack' },
      document?.legacy && muted('legacy'), muted('policyNote'),
      stale && h('div', { role: 'alert', className: 'ast-alert' }, t('error_VERSION_CONFLICT')),
      writable ? h('div', { className: 'ast-stack' },
        row(field('routingMode', h('select', { value: policy.mode, disabled, onChange: e => chooseMode(e.target.value) },
          ['fixed', 'auto', 'custom'].map(key => h('option', { key, value: key }, t(key))))),
        button('loadRouting', () => update(routingDraft(document)), busy)),
        custom ? rules() : ordered(groups, policy.groups, value => patch({ groups: value }), t('routingGroupsSelect'), policy.mode === 'fixed'),
        policy.mode !== 'fixed' && h('label', null, h('input', { type: 'checkbox', checked: policy.auto_failover,
          disabled, onChange: e => patch({ auto_failover: e.target.checked }) }), t('autoFailover')),
        h('div', { className: 'ast-stat-grid' },
          field('ceiling', h('input', { type: 'number', min: 0, max: ceiling, step: 'any', value: policy.max_group_ratio,
            disabled, onChange: e => patch({ max_group_ratio: e.target.value }) })),
          field('rpm', h('input', { type: 'number', min: 1, max: 10000, value: policy.max_requests_per_minute,
            disabled, onChange: e => patch({ max_requests_per_minute: e.target.value }) }))),
        h('input', { type: 'range', min: 0, max: ceiling, step: 'any', value: policy.max_group_ratio, 'aria-label': t('ceiling'),
          disabled: disabled || ceiling === 0, onChange: e => patch({ max_group_ratio: Number(Number(e.target.value).toFixed(4)) }) }),
        muted('zeroCeiling'), muted('routingWriteNote')) : muted('routingRejected'),
      h('details', null, h('summary', null, t('rawRouting')),
        h('div', { className: 'ast-stack' }, h('pre', null, JSON.stringify(document, null, 2)),
          field('proposal', h('textarea', { value: json, spellCheck: false, disabled: busy,
            onChange: e => { setProposal(e.target.value); clearResult(); } })),
          proposal !== null && button('restoreEditor', () => update(policy), busy))),
      proposal !== null && muted('usingJson'),
      row(button('validateProposal', validate, busy || !json || stale || writable && proposal === null && !valid),
        writable && button('routingWrite', () => canApply && run('routing', result.body, 'PUT'), disabled || !canApply)),
      result && h('div', { className: 'ast-stack', role: 'status' }, muted('proposalReady'), h('pre', null, JSON.stringify(result, null, 2)))));
}
