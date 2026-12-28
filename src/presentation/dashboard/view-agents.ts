import { attempt, call } from './api.ts';
import { button, empty, field, fill, h, heading, select } from './dom.ts';
import { ago, firstLine, pill, time } from './format.ts';
import { messageCard } from './view-messages.ts';
import type { AgentDetail, AgentView, MessageView, Settings, View } from './types.ts';

const ACTIVE = ['QUEUED', 'STARTING', 'WORKING', 'WAITING_INPUT', 'WAITING_PROVIDER'];

export function agentsView(selectedId: string): View {
  const side = h('div', { className: 'side' }, empty('Chargement…'));
  const status = h('div', { className: 'body' });
  const composer = h('div', {});
  const history = h('div', { className: 'body' });
  const form = h('div', {});
  let loaded = '';

  const refresh = async (): Promise<void> => {
    const result = await attempt(() => call<{ agents: AgentView[] }>('agents.list', { limit: 100 }));
    if (!result) return;
    fill(
      side,
      ...(result.agents.length > 0
        ? result.agents.map((agent) => agentItem(agent, agent.agentId === selectedId))
        : [empty('Aucun agent. Demande-en un dans le chat, ou lance-le ici.')]),
    );
    if (!selectedId) return;
    const [agent, messages] = await Promise.all([
      attempt(() => call<AgentDetail>('agents.status', { agentId: selectedId })),
      attempt(() => call<{ messages: MessageView[] }>('messages.list', { agentId: selectedId, limit: 50 })),
    ]);
    if (!agent || !messages) return;
    fill(status, agentStatus(agent, refresh));
    // Le champ de saisie n'est créé qu'une fois, pour ne pas effacer un message en cours d'écriture.
    if (loaded !== agent.agentId && agent.state !== 'CANCELLED' && !agent.worktreeRemoved)
      fill(composer, messageForm(agent.agentId, refresh));
    loaded = agent.agentId;
    fill(
      history,
      h('h2', {}, 'Échanges'),
      ...messages.messages.map((message) => messageCard(message, new Map([[agent.agentId, agent.name]]))),
    );
  };
  const body = selectedId
    ? h('div', { className: 'body' }, status, composer, history)
    : h('div', { className: 'body' }, empty('Choisis un agent pour voir son travail.'));
  return {
    element: h(
      'div',
      { className: 'page' },
      heading(
        'Agents',
        'Le travail en cours et les agents récents.',
        button(
          'Lancer un agent',
          async () => {
            const settings = await attempt(() => call<Settings>('settings.get'));
            if (settings)
              fill(
                form,
                spawnForm(settings, () => form.replaceChildren()),
              );
          },
          'primary',
        ),
      ),
      form,
      h('div', { className: 'split' }, side, body),
    ),
    refresh,
  };
}

function agentItem(agent: AgentView, selected: boolean): HTMLElement {
  const item = button('', () => (location.hash = `#/agents/${agent.agentId}`), 'item');
  item.setAttribute('aria-pressed', String(selected));
  fill(
    item,
    h('span', { className: 'head' }, h('b', {}, agent.name), pill(agent.state)),
    h('small', {}, firstLine(agent.objective)),
    h('small', {}, `${agent.provider}, ${ago(agent.lastActivityAt)}`),
  );
  return item;
}

function agentStatus(agent: AgentDetail, refresh: () => Promise<void>): HTMLElement {
  const act = (method: string, done: string) => async (): Promise<void> => {
    await attempt(() => call(method, { agentId: agent.agentId }), done);
    await refresh();
  };
  const running = ACTIVE.includes(agent.state);
  const duration = agent.startedAt
    ? `Tour commencé à ${time(agent.startedAt)}, dernière activité ${ago(agent.lastActivityAt)}`
    : 'Pas encore démarré';
  return h(
    'section',
    { className: 'card' },
    h(
      'div',
      { className: 'page-head' },
      h('div', { className: 'actions' }, h('h2', {}, agent.name), pill(agent.state)),
      h(
        'div',
        { className: 'actions' },
        agent.hasChanges &&
          !agent.worktreeRemoved &&
          button('Voir les modifications', () => (location.hash = `#/modifications/${agent.agentId}`)),
        running && button('Pause après ce tour', act('agents.pause', 'Pause demandée')),
        ['PAUSED', 'INTERRUPTED'].includes(agent.state) && button('Reprendre', act('agents.resume', 'Agent repris')),
        running && button('Arrêter', act('agents.cancel', 'Agent arrêté'), 'danger'),
      ),
    ),
    h('p', { className: 'text' }, agent.objective),
    h(
      'p',
      { className: 'muted' },
      `${agent.provider}${agent.model ? `, ${agent.model}` : ''}. ${agent.readOnly ? 'Lecture seule' : 'Écriture dans son worktree'}. ${agent.turns} tour(s) terminé(s). ${duration}.`,
    ),
    h(
      'p',
      { className: 'muted' },
      'Dossier : ',
      h('code', {}, agent.cwd),
      agent.branch && ', branche ',
      agent.branch && h('code', {}, agent.branch),
    ),
    agent.question &&
      h(
        'div',
        { className: 'card warn' },
        h('h3', {}, 'Question en attente'),
        h('p', { className: 'text' }, agent.question.text),
        agent.question.options.length > 0 &&
          h(
            'div',
            { className: 'actions' },
            ...agent.question.options.map((option) =>
              button(option, async () => {
                await attempt(() => call('agents.send', { agentId: agent.agentId, message: option }), 'Réponse envoyée');
                await refresh();
              }),
            ),
          ),
      ),
    agent.error &&
      h(
        'div',
        { className: 'card warn' },
        h('h3', {}, agent.error.code),
        h('p', { className: 'text' }, agent.error.message),
        agent.retryAt && h('small', {}, `Nouvel essai à ${time(agent.retryAt)}`),
      ),
    agent.result &&
      h(
        'div',
        { className: 'message' },
        h('h3', {}, 'Dernier résultat'),
        h('p', { className: 'text' }, agent.result.summary),
        !agent.result.structured && h('small', {}, 'Le moteur n’a pas suivi le format demandé : ce texte est sa réponse brute.'),
        agent.result.issues.length > 0 &&
          h(
            'ul',
            { className: 'plain' },
            ...agent.result.issues.map((issue) =>
              h('li', {}, `${issue.description}${issue.file ? ` (${issue.file}${issue.line ? `:${issue.line}` : ''})` : ''}`),
            ),
          ),
      ),
    agent.recentActivity.length > 0 &&
      h(
        'details',
        {},
        h('summary', {}, 'Activité récente'),
        h('ul', { className: 'plain' }, ...agent.recentActivity.slice(-15).map((line) => h('li', {}, line))),
      ),
  );
}

function messageForm(agentId: string, refresh: () => Promise<void>): HTMLElement {
  const input = h('textarea', { placeholder: 'Une consigne, une correction ou une réponse' });
  const send = (interrupt: boolean) => async (): Promise<void> => {
    if (!input.value.trim()) return;
    const sent = await attempt(() => call('agents.send', { agentId, message: input.value, interrupt }), 'Message enregistré');
    if (sent) input.value = '';
    await refresh();
  };
  return h(
    'section',
    { className: 'card' },
    field('Écrire à cet agent', input, 'S’il travaille, il lira le message à la fin de son tour.'),
    h('div', { className: 'actions' }, button('Envoyer', send(false), 'primary'), button('Interrompre et envoyer', send(true))),
  );
}

function spawnForm(settings: Settings, close: () => void): HTMLElement {
  const profile = select(
    Object.entries(settings.profiles).map(([key, item]) => [key, item.label] as const),
    'coder',
  );
  const provider = select(
    [
      ['', 'Selon le profil'],
      ['opencode', 'OpenCode'],
      ['codex', 'Codex'],
      ['claude', 'Claude Code'],
    ],
    '',
  );
  const repo = h('input', { value: localStorage.getItem('repo') ?? '', placeholder: '/chemin/du/depot', spellcheck: 'false' });
  const task = h('textarea', { placeholder: 'Décris la tâche complètement : l’agent ne voit pas ta conversation.' });
  return h(
    'section',
    { className: 'card' },
    h('h2', {}, 'Lancer un agent'),
    h('div', { className: 'grid' }, field('Profil', profile), field('Moteur', provider)),
    field('Dépôt Git', repo),
    field('Tâche', task),
    h(
      'div',
      { className: 'actions' },
      button(
        'Lancer',
        async () => {
          const agent = await attempt(
            () =>
              call<AgentView>('agents.spawn', {
                profile: profile.value,
                repoPath: repo.value.trim(),
                task: task.value,
                ...(provider.value ? { provider: provider.value } : {}),
              }),
            'Agent lancé',
          );
          if (!agent) return;
          localStorage.setItem('repo', repo.value.trim());
          location.hash = `#/agents/${agent.agentId}`;
        },
        'primary',
      ),
      button('Fermer', close),
    ),
  );
}
