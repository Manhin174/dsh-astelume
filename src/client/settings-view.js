import { routeHealth } from './api.js';

const vendors = [
  ['Anthropic', /^(?:anthropic|claude)(?:[./:-]|$)/i],
  ['OpenAI', /^(?:openai|gpt|chatgpt|o[134]|dall-e|sora|tts|whisper|codex|text-embedding)(?:[./:-]|$)/i],
  ['Google', /^(?:google|gemini|gemma|imagen|veo|lyria)(?:[./:-]|$)/i],
  ['DeepSeek', /^deepseek(?:[./:-]|$)/i],
  ['xAI', /^(?:xai|grok)(?:[./:-]|$)/i],
];

export function modelFamilies(routes, media, status) {
  const models = new Map();
  for (const row of [...routes, ...media]) {
    const id = row.model;
    if (!models.has(id)) {
      const vendor = vendors.find(([, pattern]) => pattern.test(id))?.[0] ?? 'other';
      models.set(id, { id, vendor, flags: new Set(), health: new Map() });
    }
    const item = models.get(id);
    if (row.kind) item.flags.add(row.kind);
    if (row.input_modalities?.includes('image')) item.flags.add('vision');
    if (row.reasoning?.some(level => level !== 'off')) item.flags.add('reasoning');
    if (row.protocol && !item.health.has(row.group)) {
      const health = routeHealth(status, id, row.group);
      if (health) item.health.set(row.group, health);
    }
  }
  const families = new Map([...vendors.map(([vendor]) => vendor), 'other'].map(vendor => [vendor, []]));
  for (const entry of models.values()) families.get(entry.vendor).push(entry);
  return families;
}

export function healthIndicator(h, t, group, health) {
  if (!health) return null;
  const label = `${group} · ${t('latency')} ${health.ttft === null ? '—' : `${health.ttft} ms`} · ${t('successRate')} ${health.success === null ? '—' : `${health.success}%`} · ${health.samples} ${t('requests')}`;
  return h('span', { key: group, className: 'ast-health', title: label, 'aria-label': label },
    h('span', { className: `ast-dot ast-dot-${health.status}`, 'aria-hidden': true }),
    h('span', null, group), health.detail && h('span', null, health.detail));
}

// SVG stays resolution-independent. The full hit area and keyboard controls
// expose exact native values even for empty or sub-pixel bars.
export function usageChart(h, t, report, focused, setFocused) {
  const { buckets, quota_per_unit: unit } = report;
  if (!Array.isArray(buckets) || !buckets.length) return null;
  const dollars = Number.isSafeInteger(unit) && unit > 0;
  const maximum = Math.max(1, ...buckets.map(bucket => bucket.quota));
  const width = 600;
  const step = width / buckets.length;
  const height = 100;
  const dates = new Intl.DateTimeFormat(undefined, {
    month: 'short', day: 'numeric', ...(report.range === 'day' ? { hour: '2-digit', minute: '2-digit' } : {}),
  });
  const formatTime = stamp => dates.format(stamp * 1000);
  const cost = quota => dollars ? `$${quota / unit}` : `${quota.toLocaleString()} SITE_QUOTA`;
  const detail = bucket => [
    formatTime(bucket.timestamp), dollars ? `${cost(bucket.quota)} (${bucket.quota.toLocaleString()} SITE_QUOTA)` : cost(bucket.quota),
    `${t('tokens')} ${bucket.tokens.toLocaleString()}`, `${t('requests')} ${bucket.requests.toLocaleString()}`,
  ].join(' · ');
  const current = focused != null && buckets[focused] ? focused : null;
  const describe = index => [formatTime(buckets[index].timestamp), cost(buckets[index].quota)].join(' · ');
  return h('figure', { className: 'ast-chart' },
    h('svg', { viewBox: `0 0 ${width} ${height + 4}`, preserveAspectRatio: 'none', role: 'group', 'aria-label': t('spendingTrend'),
      onMouseLeave: () => setFocused(null), onBlur: () => setFocused(null) },
    [0, .5, 1].map(p => h('line', { key: p, x1: 0, x2: width, y1: height * p + 2, y2: height * p + 2, className: 'ast-gridline' })),
    buckets.map((bucket, index) => {
      const bar = bucket.quota === 0 ? 0 : Math.max(2, Math.round(height * bucket.quota / maximum));
      const label = detail(bucket);
      const focus = () => setFocused(index);
      return h('g', { key: index, className: 'ast-column', 'data-active': current === index, role: 'img', 'aria-label': label,
        tabIndex: index === (current ?? buckets.length - 1) ? 0 : -1, onFocus: focus, onMouseEnter: focus, onClick: focus,
        onKeyDown: event => {
          const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: buckets.length - 1 }[event.key];
          if (!Number.isInteger(next)) return;
          event.preventDefault();
          event.currentTarget.parentNode.querySelectorAll('g')[Math.min(buckets.length - 1, Math.max(0, next))]?.focus();
        } },
      h('title', null, label),
      h('rect', { x: step * index, y: 0, width: step, height: height + 4, fill: 'transparent' }),
      h('rect', { x: step * (index + .14), y: height - bar + 2, width: step * .72, height: bar, rx: Math.min(3, bar / 2), className: 'ast-bar' }));
    })),
    h('figcaption', { 'aria-live': 'polite' }, current === null
      ? [h('span', { key: 'left' }, describe(0)), h('span', { key: 'right' }, describe(buckets.length - 1))]
      : detail(buckets[current])));
}

export function describeCapability(row, t) {
  const facts = [];
  for (const [key, label] of [
    ['sizes', 'sizes'], ['aspect_ratios', 'aspectRatios'], ['durations', 'durations'],
    ['voices', 'voices'], ['formats', 'formats'], ['speeds', 'speeds'], ['qualities', 'imageQuality'], ['counts', 'imageCount'],
  ]) {
    if (row[key]?.length) facts.push(`${t(label)} ${row[key].join(', ')}`);
  }
  if (row.max_reference_images) facts.push(`${t('imageReference')} ${row.max_reference_images}`);
  if (row.supports_mask) facts.push(t('imageMask'));
  if (row.pricing_mode) facts.push(row.pricing_mode);
  if (Array.isArray(row.billing_basis) && row.billing_basis.length) facts.push(row.billing_basis.join(', '));
  else if (typeof row.billing_basis === 'string') facts.push(row.billing_basis);
  if (Number.isSafeInteger(row.valid_until) && row.valid_until > 0) facts.push(`${t('expires')} ${new Date(row.valid_until * 1000).toLocaleString()}`);
  return facts.join(' · ');
}
