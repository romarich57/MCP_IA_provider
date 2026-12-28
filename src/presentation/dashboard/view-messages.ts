import { attempt, call } from './api.ts';
import { empty, fill, h, heading } from './dom.ts';
import { pill, time } from './format.ts';
import type { AgentView, MessageView, View } from './types.ts';

const TYPES: Record<string, string> = {
  TASK: 'Mission',
  QUESTION: 'Question',
  RESPONSE: 'Réponse',
  PROGRESS: 'Avancement',
  REVIEW: 'Relecture',
  CORRECTION: 'Correction',
  RESULT: 'Résultat',
  ERROR: 'Erreur',
  BLOCKED: 'Blocage',
  CANCELLED: 'Annulation',
  ACKNOWLEDGEMENT: 'Accusé de réception',
};
const PEOPLE: Record<string, string> = { host: 'Modèle principal', user: 'Toi', system: 'Workflow' };

export function messageCard(message: MessageView, names: ReadonlyMap<string, string>): HTMLElement {
  const nameOf = (id: string): string => PEOPLE[id] ?? names.get(id) ?? id;
  return h(
    'article',
    { className: `message${message.from === 'user' ? ' mine' : ''}` },
    h(
      'div',
      { className: 'meta' },
      h('b', {}, `${nameOf(message.from)} → ${nameOf(message.to)}`),
      h('span', {}, TYPES[message.type] ?? message.type),
      h('time', {}, time(message.createdAt)),
      pill(message.status),
      message.attempts > 1 && h('span', {}, `${message.attempts} essais`),
      message.workflowId && h('a', { href: `#/workflows/${message.workflowId}` }, 'Workflow'),
    ),
    h('p', { className: 'text' }, message.content),
    message.error && h('small', {}, message.error),
  );
}

export function messagesView(): View {
  const list = h('div', { className: 'body' }, empty('Chargement…'));
  return {
    element: h(
      'div',
      { className: 'page' },
      heading('Messages', 'Tous les échanges, les plus récents d’abord. Pour écrire à un agent, ouvre-le dans Agents.'),
      list,
    ),
    refresh: async () => {
      const [result, agents] = await Promise.all([
        attempt(() => call<{ messages: MessageView[] }>('messages.list', { limit: 100 })),
        attempt(() => call<{ agents: AgentView[] }>('agents.list', { limit: 200 })),
      ]);
      if (!result || !agents) return;
      const names = new Map(agents.agents.map((agent) => [agent.agentId, `${agent.name} (${agent.provider})`]));
      fill(
        list,
        ...(result.messages.length > 0
          ? result.messages.toReversed().map((message) => messageCard(message, names))
          : [empty('Aucun message pour l’instant.')]),
      );
    },
  };
}
