import { PluginError, ensure, text } from './contract.js';
import { preferredProtocol } from './catalog.js';

// Preferences narrow the currently admitted routes; they never create a route.
export class SessionPreferences {
  constructor(capacity = 1024) { this.entries = new Map(); this.capacity = capacity; }
  clear() { this.entries.clear(); }
  key(session, model) {
    ensure((session == null || session === '' || text(session, 512)) && text(model), 'INVALID_SESSION_ROUTE');
    return JSON.stringify([session || '', model]);
  }
  save(rows, { session, model, group, protocol }) {
    const row = rows.find(r => r.model === model && r.group === group && r.protocol === protocol);
    if (!row) throw new PluginError('ROUTE_NOT_IN_POLICY', 403);
    const key = this.key(session, model);
    const choice = { model, group, protocol };
    this.entries.delete(key);
    this.entries.set(key, choice);
    if (this.entries.size > this.capacity) this.entries.delete(this.entries.keys().next().value);
    return choice;
  }
  // prepareCall receives the model but not the eventual session or purpose.
  // Freeze just this model’s choices until those request fields are available.
  snapshot(model) {
    const copy = new SessionPreferences(this.capacity);
    for (const [key, choice] of this.entries) {
      if (choice.model === model) copy.entries.set(key, { ...choice });
    }
    return copy;
  }
  resolve(rows, id, session, saved) {
    const exact = rows.find(r => r.id === id);
    if (exact) return exact;
    const candidates = rows.filter(r => r.model === id);
    if (!candidates.length) throw new PluginError('ROUTE_NOT_IN_POLICY', 403);
    const choice = this.entries.get(this.key(session, id)) ?? this.entries.get(this.key('', id));
    const match = pref => candidates.find(r => r.group === pref?.group && r.protocol === pref?.protocol);
    if (choice) {
      const picked = match(choice);
      if (!picked) throw new PluginError('ROUTE_NOT_IN_POLICY', 403);
      return picked;
    }
    if (saved?.model === id && match(saved)) return match(saved);
    const group = candidates.filter(r => r.group === candidates[0].group);
    const protocol = preferredProtocol(id, group.map(r => r.protocol));
    return group.find(r => r.protocol === protocol) ?? group[0];
  }
}
