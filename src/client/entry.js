import { dictionaries } from './i18n.js';
import { NS } from './api.js';
import { Page } from './settings-page.js';
import { createModelSelect } from './model-picker.js';

export function createPlugin(req) {
  const AstelumeModelSelect = createModelSelect(req);
  return {
    inject: ['slots', 'locale'],
    apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, dictionaries), 'dsh-astelume locale');
      ctx.slots.inject('plugins.bundle.config', () =>
        ctx.slots.register({ name: 'plugins.bundle.config', key: NS, locale: NS }, Page));

      if (typeof ctx.inject === 'function') {
        ctx.inject(['slots', 'modelDirectories', 'sessions'], scope => {
          const models = scope.modelDirectories;
          const sessions = scope.sessions;
          scope.slots.inject('conversation.input.model', () => scope.slots.register({
            name: 'conversation.input.model',
            priority: -5,
            locale: NS,
            children: { 'conversation.input.model.label': { kind: 'single', scope: 'session', inline: true } },
            inject: sessionId => {
              const directory = models.directoryFor(sessionId);
              const available = sessions.subagentAddress(sessionId) === void 0;
              return {
                available,
                directory: directory.store,
                load: () => { if (available) directory.load().catch(() => {}); },
                resolveText: text => ctx.locale.resolveText(text),
                select: selection => available ? directory.select(selection) : Promise.resolve(void 0),
              };
            },
          }, AstelumeModelSelect));
        });
      }
    },
  };
}
