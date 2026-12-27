import { dictionaries } from './i18n.js';
import { NS } from './api.js';
import { registerPresentation } from './surface.js';
import { Page } from './settings-page.js';
import { createModelSelect } from './model-picker.js';
import { createModelLabel, createRouteControls, registerRouteControls } from './group-level.js';
import { modelSelectable, createUnifiedPicker, loadSharedPicker, registerUnifiedPicker, resolveSharedPickerSync } from './unified-picker.js';

export function createPlugin(req) {
  const React = req('react');
  const AstelumeModelSelect = createModelSelect(req);
  const ModelLabel = createModelLabel(React);
  const RouteControls = createRouteControls(React);
  const UnifiedPicker = createUnifiedPicker(React);
  return {
    inject: ['slots', 'locale'],
    apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, dictionaries), 'dsh-astelume locale');
      const hasSettingsSection = ctx.slots.spec?.('settings.section') || typeof ctx.slots.getVersion === 'function';
      if (hasSettingsSection) {
        const label = () => (typeof ctx.locale.bind === 'function' ? ctx.locale.bind(NS)('title') : 'Astelume');
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register({ name: 'settings.section', id: 'astelume', order: -5, label, locale: NS }, Page));
      }
      registerPresentation(ctx, React);
      ctx.slots.inject('plugins.bundle.config', () =>
        ctx.slots.register({ name: 'plugins.bundle.config', key: NS, locale: NS }, Page));

      if (typeof ctx.inject === 'function') {
        ctx.inject(['slots', 'modelDirectories', 'sessions'], scope => {
          const models = scope.modelDirectories;
          const sessions = scope.sessions;
          const mountFallback = () => {
            // 0.4 may activate our scope before the native picker's child
            // declarations. Its registry defers inject() until those exist.
            const hasNativeSlots = typeof scope.slots.entriesOfSlot === 'function' || typeof scope.slots.spec === 'function' &&
              Boolean(scope.slots.spec('conversation.input.model.options')) &&
              Boolean(scope.slots.spec('conversation.input.model.pane'));
            if (hasNativeSlots) {
              registerRouteControls(scope.slots, models, RouteControls, ModelLabel, text => ctx.locale.resolveText(text));
              return undefined;
            }
            const declareLabel = typeof scope.slots.spec !== 'function' || !scope.slots.spec('conversation.input.model.label');
            return scope.slots.inject('conversation.input.model', () => scope.slots.register({
              name: 'conversation.input.model',
              priority: -5,
              locale: NS,
              ...(declareLabel ? { children: { 'conversation.input.model.label': { kind: 'single', scope: 'session', inline: true } } } : {}),
              inject: sessionId => {
                const directory = models.directoryFor(sessionId);
                const available = modelSelectable(sessions.subagentAddress(sessionId));
                return {
                  available,
                  directory: directory.store,
                  load: () => { if (available) directory.load().catch(() => {}); },
                  resolveText: text => ctx.locale.resolveText(text),
                  select: selection => available ? directory.select(selection) : Promise.resolve(void 0),
                };
              },
            }, AstelumeModelSelect));
          };

          const syncShared = resolveSharedPickerSync(req);
          if (syncShared) {
            registerUnifiedPicker(scope.slots, models, syncShared, UnifiedPicker, scope);
            return;
          }
          if (typeof req?.async === 'function') {
            let disposed = false;
            let release;
            scope.effect?.(() => () => { disposed = true; release?.(); release = undefined; }, 'dsh-astelume picker');
            loadSharedPicker(req).then(shared => {
              if (disposed) return;
              release = shared
                ? registerUnifiedPicker(scope.slots, models, shared, UnifiedPicker, scope)
                : mountFallback();
            }).catch(() => {
              if (!disposed) release = mountFallback();
            });
            return;
          }
          mountFallback();
        });
      }
    },
  };
}
