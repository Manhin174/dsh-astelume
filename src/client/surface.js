import { NS, request } from './api.js';

// Same cut and facets as the official star-prism.svg. Keep gradient IDs unique
// when the sidebar, onboarding and configuration page are mounted together.
export function createPrism(React) {
  const h = React.createElement;
  return function Prism({ size = 20, active = false }) {
    const prefix = `ast-${React.useId?.() ?? 'star'}-`;
    const url = id => `url(#${prefix}${id})`;
    const use = (id, props = {}) => h('use', { href: `#${prefix}${id}`, ...props });
    const gradient = (id, options, stops) => h(options ? 'linearGradient' : 'radialGradient',
      { id: prefix + id, ...options }, stops.map(([offset, stopColor, stopOpacity]) =>
        h('stop', { key: offset, offset, stopColor, stopOpacity })));
    return h('svg', { width: size, height: size, viewBox: '0 0 520 520', fill: 'none', 'aria-hidden': true,
      style: { flex: 'none', filter: active ? 'drop-shadow(0 1px 3px #438ee878)' : 'saturate(.65)' } },
    h('defs', null,
      gradient('pool', null, [[0, '#74ACFF', .6], [.5, '#4FD1C5', .21], [1, '#1E63D5', 0]]),
      gradient('edge', { x2: .85, y2: 1 }, [[0, '#fff'], [.22, '#74ACFF'], [.38, '#fff'], [.53, '#0D7A7A'], [.58, '#fff'], [.82, '#1E63D5'], [1, '#fff']]),
      gradient('ice', { x1: 0, y1: 1, x2: 1, y2: .2 }, [[0, '#1E63D5'], [.24, '#74ACFF', .72], [.46, '#fff'], [.65, '#c6ebff', .47], [.88, '#9cabde'], [1, '#fff']]),
      gradient('glass', { x2: .25, y2: 1 }, [[0, '#fff'], [.31, '#74ACFF', .36], [.68, '#e2f9ff'], [.82, '#4FD1C5', .72], [1, '#1E63D5']]),
      gradient('flare', { x2: 1, y2: .32 }, [[0, '#B45309', .38], [.2, '#F6B756'], [.33, '#fff'], [.7, '#fff', 0]]),
      gradient('core', null, [[0, '#fff'], [.4, '#fff', .67], [1, '#c1e5ff', 0]]),
      h('path', { id: prefix + 'cut', d: 'M260 38C292 195 318 220 480 256Q488 260 480 264C318 300 292 325 264 480Q260 490 256 480C224 325 198 300 40 264Q30 260 40 256C198 220 224 195 256 38Q258 31 260 38Z' }),
      h('g', { id: prefix + 'pair', stroke: '#fff', strokeOpacity: .64, strokeLinejoin: 'round' },
        h('path', { fill: url('ice'), d: 'M260 45C288 187 308 210 340 180L282 236 260 260Z' }),
        h('path', { fill: url('glass'), d: 'M260 45Q283 160 326 194Q356 226 475 260L330 248 260 260 296 203Z' }),
        h('path', { fill: url('ice'), d: 'M260 260 330 248 475 260Q361 224 330 202Z' }),
        h('path', { fill: url('core'), d: 'M261 67Q280 212 326 223L450 259 326 246 261 260Z' })),
      h('clipPath', { id: prefix + 'outline' }, use('cut'))),
    h('ellipse', { cx: 266, cy: 435, rx: 247, ry: 59, fill: url('pool') }),
    h('ellipse', { cx: 236, cy: 434, rx: 196, ry: 14, fill: url('core') }),
    h('g', { transform: 'translate(0 6) rotate(11 260 260) scale(1 .96)' },
      use('cut', { transform: 'translate(2 11)', fill: url('edge'), stroke: url('glass'), strokeWidth: 6 }),
      use('cut', { fill: url('glass'), stroke: url('edge'), strokeWidth: 5 }),
      h('g', { clipPath: url('outline') },
        [0, 90, 180, 270].map(angle => use('pair', { key: angle, transform: `rotate(${angle} 260 260)` })),
        h('path', { d: 'M40 261 207 292 261 257 240 339Z', fill: url('flare') }),
        h('circle', { cx: 260, cy: 260, r: 90, fill: url('core') })),
      use('cut', { stroke: '#fff', strokeWidth: 2.4 }),
      use('cut', { transform: 'translate(14 14) scale(.946)', stroke: url('edge'), strokeWidth: 3 })));
  };
}

const statusListeners = new Set();
const pickerListeners = new Set();
let stopWatching;

// Only read the host's in-memory state. A session-route read could refresh the
// gateway, so neither focus changes nor the timer below repeat those requests.
export function watchPickerStatus(update) {
  pickerListeners.add(update);
  if (!stopWatching && typeof document !== 'undefined' && window.addEventListener) {
    const controller = new AbortController();
    let timer, running = false;
    const poll = async () => {
      clearTimeout(timer);
      if (running || document.hidden || controller.signal.aborted) return;
      running = true;
      try {
        const status = await request('status', 'GET', undefined, controller.signal);
        if (!controller.signal.aborted) broadcastStatus(status);
      } catch { /* A missing local snapshot keeps the last measured values. */ }
      finally {
        running = false;
        if (!controller.signal.aborted && !document.hidden) timer = setTimeout(poll, 45000);
      }
    };
    document.addEventListener('visibilitychange', poll);
    window.addEventListener('focus', poll);
    timer = setTimeout(poll, 45000);
    stopWatching = () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', poll);
      window.removeEventListener('focus', poll);
      stopWatching = undefined;
    };
  }
  return () => {
    pickerListeners.delete(update);
    if (!pickerListeners.size) stopWatching?.();
  };
}

export function broadcastStatus(state) {
  const identity = state.connected ? state.auth_mode ?? 'connected' : 'disconnected';
  for (const listener of statusListeners) listener(identity);
  for (const listener of pickerListeners) listener(state);
}

export function registerPresentation(ctx, React) {
  const h = React.createElement;
  const Prism = createPrism(React);
  const register = (name, options, component) => {
    if (ctx.slots.spec?.(name) || typeof ctx.slots.getVersion === 'function') {
      ctx.slots.inject(name, () => ctx.slots.register({ name, ...options }, component));
    }
  };
  register('settings.section.icon', { id: 'astelume' }, Prism);

  function ConnectionBadge({ subject, t }) {
    const own = subject?.pkg?.name === NS || subject?.kind === 'item' && subject.id === NS;
    const [mode, setMode] = React.useState(null);
    React.useEffect(() => {
      if (!own) return;
      const controller = new AbortController();
      let updated = false;
      const update = value => { updated = true; setMode(value); };
      statusListeners.add(update);
      request('status', 'GET', undefined, controller.signal).then(state => {
        if (!controller.signal.aborted && !updated) setMode(state.connected ? state.auth_mode ?? 'connected' : 'disconnected');
      }).catch(() => { if (!controller.signal.aborted && !updated) setMode('unknown'); });
      return () => { controller.abort(); statusListeners.delete(update); };
    }, [own]);
    if (!own || !mode) return null;
    const label = mode === 'device' ? `${t('connected')} · ${t('mode_device')}`
      : ['api_key', 'env'].includes(mode) ? t('keyLabel') : t(mode);
    return h('span', { role: 'status', style: { fontSize: 12, padding: '2px 8px', borderRadius: 20,
      color: ['disconnected', 'unknown'].includes(mode) ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-brand-primary)',
      background: 'var(--dsw-alias-bg-layer-2)' } }, label);
  }
  register('plugins.detail.badge', { id: NS, locale: NS }, ConnectionBadge);
  register('plugins.bundle.activation', { key: NS, locale: NS },
    function Activation({ packageName, onDismiss, onOpenDetails, t }) {
      if (packageName !== NS) return null;
      const open = () => {
        const navigation = ctx.get?.('settingsNavigation');
        if (typeof navigation?.open !== 'function') return onOpenDetails();
        navigation.open({ section: 'astelume' });
        onDismiss();
      };
      return h('aside', { 'aria-label': t('title'), style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center',
        gap: 12, padding: 16, borderRadius: 14, background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)' } },
      h(Prism, { size: 36, active: true }),
      h('div', { style: { flex: '1 1 200px' } }, h('strong', null, t('title')), h('div', null, t('activation'))),
      h('button', { type: 'button', onClick: open, style: { color: 'var(--dsw-alias-brand-primary)', cursor: 'pointer' } }, t('openSettings')),
      h('button', { type: 'button', onClick: onDismiss, style: { cursor: 'pointer' } }, t('dismiss')));
    });
}
