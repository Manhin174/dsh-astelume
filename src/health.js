// Connection-local, bounded evidence. Only numeric observations and known
// error codes are retained. Never keep exception objects, prompts or headers.
const errors = new Set(['RATE_LIMIT', 'SERVER', 'QUOTA', 'AUTH', 'TIMEOUT', 'TRANSPORT', 'EMPTY_RESPONSE', 'INVALID_RESPONSE']);
const keyOf = (model, group) => JSON.stringify([model, group]);

export class Health {
  constructor(window = 20, capacity = 256) {
    if (![window, capacity].every(n => Number.isSafeInteger(n) && n > 0 && n <= 4096)) throw new RangeError('Invalid health limits');
    this.window = window;
    this.capacity = capacity;
    this.rings = new Map();
  }
  clear() { this.rings.clear(); }
  record(model, group, ttft, code) {
    if (code === 'ABORTED' || [model, group].some(value => typeof value !== 'string' || !value || value.length > 256 ||
      /(?:[\x00-\x1f]|sk-|bearer\s|device_code|code_verifier|idempotency[-_]key)/i.test(value))) return;
    const key = keyOf(model, group);
    const ring = this.rings.get(key) ?? { model, group, samples: [], next: 0 };
    ring.samples[ring.next] = {
      ttft: Number.isFinite(ttft) && ttft >= 0 ? Math.round(ttft) : null,
      code: code ? errors.has(code) ? code : 'INVALID_RESPONSE' : null,
    };
    ring.next = (ring.next + 1) % this.window;
    this.rings.delete(key);
    this.rings.set(key, ring);
    if (this.rings.size > this.capacity) this.rings.delete(this.rings.keys().next().value);
  }
  get(model, group) {
    const ring = this.rings.get(keyOf(model, group));
    if (!ring) return null;
    let failures = 0, elapsed = 0, measured = 0, last_error = null;
    const samples = ring.samples.length;
    for (let i = 0; i < samples; i++) {
      const sample = ring.samples[(ring.next + i) % samples];
      if (sample.code) { last_error = sample.code; failures++; }
      if (sample.ttft !== null) { elapsed += sample.ttft; measured++; }
    }
    const success_rate = (samples - failures) / samples;
    const latest = ring.samples[(ring.next + samples - 1) % samples];
    const status = success_rate < 0.5 ? 'red' : latest.code || success_rate < 0.9 ? 'amber' : 'green';
    return { model, group, ttft_ms: measured ? Math.round(elapsed / measured) : null, success_rate, samples, last_error, status };
  }
  snapshot() { return Array.from(this.rings.values(), ({ model, group }) => this.get(model, group)); }
}
