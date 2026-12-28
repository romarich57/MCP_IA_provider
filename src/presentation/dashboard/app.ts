import { openSession, call } from './api.ts';
import { fill, h } from './dom.ts';
import type { AgentView, View } from './types.ts';
import { agentsView } from './view-agents.ts';
import { changesView } from './view-changes.ts';
import { connectView } from './view-connect.ts';
import { messagesView } from './view-messages.ts';
import { profilesView } from './view-profiles.ts';
import { providersView } from './view-providers.ts';
import { settingsView } from './view-settings.ts';
import { workflowsView } from './view-workflows.ts';

const ROUTES: Record<string, [string, (argument: string) => View]> = {
  connexion: ['Connexion', connectView],
  providers: ['Providers', providersView],
  profils: ['Profils', profilesView],
  agents: ['Agents', agentsView],
  workflows: ['Workflows', workflowsView],
  modifications: ['Modifications', changesView],
  messages: ['Messages', messagesView],
  reglages: ['Réglages', settingsView],
};
const EVENTS = ['agent.state', 'agent.progress', 'message', 'workflow', 'settings', 'reset'];

let current: View | null = null;
let version = '';
let connected = false;
let waiting = 0;

function route(): [string, string] {
  const [name = '', argument = ''] = location.hash.replace(/^#\/?/, '').split('/');
  return name in ROUTES ? [name, argument] : ['connexion', ''];
}

function drawNav(): void {
  const nav = document.getElementById('nav');
  if (!nav) return;
  const [active] = route();
  fill(
    nav,
    h('strong', {}, 'Orchestrateur'),
    ...Object.entries(ROUTES).map(([id, [label]]) =>
      h(
        'a',
        { href: `#/${id}`, 'aria-current': id === active ? 'page' : null },
        label,
        id === 'agents' && waiting > 0 && h('span', { className: 'count', title: 'Agents qui attendent ta réponse' }, waiting),
      ),
    ),
    h('footer', {}, connected ? 'Daemon connecté' : 'Connexion au daemon perdue', h('br'), h('code', {}, `${location.host}, v${version}`)),
  );
}

function show(): void {
  const main = document.getElementById('main');
  const [name, argument] = route();
  const entry = ROUTES[name];
  if (!main || !entry) return;
  document.title = `${entry[0]}, orchestrateur d'agents`;
  current = entry[1](argument);
  fill(main, current.element);
  drawNav();
  void current.refresh?.();
}

async function countQuestions(): Promise<void> {
  const { agents } = await call<{ agents: AgentView[] }>('agents.list', { activeOnly: true });
  waiting = agents.filter((agent) => agent.state === 'WAITING_INPUT').length;
  drawNav();
}

/** Regroupe les événements proches : un agent bavard ne doit pas recharger la page en boucle. */
function listen(): void {
  let timer = 0;
  const update = (): void => {
    if (timer) return;
    timer = window.setTimeout(() => {
      timer = 0;
      void current?.refresh?.();
      void countQuestions().catch(() => undefined);
    }, 150);
  };
  const source = new EventSource('/api/events');
  for (const name of EVENTS) source.addEventListener(name, update);
  source.addEventListener('ready', () => {
    connected = true;
    update();
    drawNav();
  });
  source.addEventListener('error', () => {
    connected = false;
    drawNav();
  });
}

async function start(): Promise<void> {
  try {
    version = await openSession();
  } catch {
    document.getElementById('nav')?.remove();
    fill(
      document.getElementById('main') as HTMLElement,
      h('h1', {}, 'Session fermée'),
      h('p', {}, 'Pour ouvrir le tableau de bord, lance dans un terminal :'),
      h('pre', {}, 'npx mcp-agent-orchestrator dashboard'),
    );
    return;
  }
  window.addEventListener('hashchange', () => {
    show();
    document.getElementById('main')?.focus();
  });
  show();
  listen();
}

void start();
