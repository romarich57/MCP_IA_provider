import { attempt, call } from './api.ts';
import { button, fill, h, heading } from './dom.ts';
import type { View } from './types.ts';

const TERMINAL = 'Une seule fois, dans ton terminal.';

interface Host {
  name: string;
  how: string;
  where: string;
  code: string;
  check: string;
  note: string;
}

const quote = (part: string): string => (/\s/.test(part) ? `"${part}"` : part);

function hosts(launch: readonly string[]): Host[] {
  const server = launch.map(quote).join(' ');
  return [
    {
      name: 'Claude Code',
      how: 'Une commande',
      where: TERMINAL,
      code: `claude mcp add --scope user orchestrator -- ${server}`,
      check: 'claude mcp list',
      note: 'Une attente longue passe en arrière-plan : tu peux continuer à écrire.',
    },
    {
      name: 'Codex',
      how: 'Une commande',
      where: TERMINAL,
      code: `codex mcp add orchestrator -- ${server}`,
      check: 'codex mcp list',
      note: 'Codex coupe un appel après 60 secondes par défaut. L’attente rend la main avant, puis reprend.',
    },
    {
      name: 'OpenCode',
      how: 'Une commande',
      where: TERMINAL,
      code: `opencode mcp add orchestrator -- ${server}`,
      check: 'opencode mcp list',
      note: 'OpenCode peut piloter et fournir des agents. Un agent ne peut jamais en lancer un autre.',
    },
    {
      name: 'Antigravity',
      how: 'Un fichier à compléter',
      where: 'Dans ~/.gemini/config/mcp_config.json',
      code: JSON.stringify({ mcpServers: { orchestrator: { command: launch[0], args: launch.slice(1) } } }, null, 2),
      check: 'MCP Servers, dans le panneau de l’agent',
      note: 'Antigravity pilote les agents, mais ne sert pas d’agent. Si le fichier contient déjà des serveurs, ajoute seulement le bloc « orchestrator ».',
    },
  ];
}

export function connectView(): View {
  const tabs = h('div', { className: 'grid' });
  const panel = h('section', { className: 'card' });
  let list: Host[] = [];
  const draw = (selected: number): void => {
    const host = list[selected];
    if (!host) return;
    fill(
      tabs,
      ...list.map((item, index) => {
        const tab = button('', () => draw(index), 'item');
        tab.setAttribute('aria-pressed', String(index === selected));
        fill(tab, h('b', {}, item.name), h('small', {}, item.how));
        return tab;
      }),
    );
    fill(
      panel,
      h('div', {}, h('h2', {}, '1. Ajoute l’orchestrateur'), h('p', { className: 'muted' }, host.where)),
      h('pre', {}, host.code),
      h(
        'div',
        {},
        button('Copier', () => attempt(() => navigator.clipboard.writeText(host.code), 'Copié')),
      ),
      h(
        'div',
        {},
        h('h2', {}, '2. Vérifie'),
        h('p', { className: 'muted' }, 'La liste doit afficher « orchestrator » : ', h('code', {}, host.check)),
      ),
      h(
        'div',
        {},
        h('h2', {}, '3. Demande dans le chat'),
        h('p', { className: 'text' }, '« Fais coder la page de connexion par Développeur, puis fais-la relire par Relecteur. »'),
      ),
      h('p', { className: 'message' }, host.note),
    );
  };
  void attempt(() => call<{ launch: string[] }>('system.health')).then((health) => {
    list = hosts(health?.launch ?? []);
    draw(0);
  });
  return {
    element: h(
      'div',
      { className: 'page' },
      heading('Connexion', 'Choisis l’outil où tu discutes. C’est lui qui pilotera tes agents.'),
      tabs,
      panel,
    ),
  };
}
