import { attempt, call } from './api.ts';
import { button, empty, fill, h, heading } from './dom.ts';
import { ago, firstLine } from './format.ts';
import type { AgentDetail, AgentView, View } from './types.ts';

interface Diff {
  files: { path: string; status: string; additions: number; deletions: number }[];
  patch: string;
  truncated: boolean;
  commit: string | null;
  conflicts: string[];
}

export function changesView(selectedId: string): View {
  const side = h('div', { className: 'side' }, empty('Chargement…'));
  const body = h('div', { className: 'body' }, empty('Choisis un agent pour lire ses modifications.'));
  let shown = '';
  const refresh = async (): Promise<void> => {
    const result = await attempt(() => call<{ agents: AgentView[] }>('agents.list', { limit: 200 }));
    if (!result) return;
    const changed = result.agents.filter((agent) => agent.hasChanges);
    fill(
      side,
      ...(changed.length > 0
        ? changed.map((agent) => {
            const item = button('', () => (location.hash = `#/modifications/${agent.agentId}`), 'item');
            item.setAttribute('aria-pressed', String(agent.agentId === selectedId));
            fill(
              item,
              h(
                'span',
                { className: 'head' },
                h('b', {}, agent.name),
                agent.mergedCommit ? h('span', { className: 'pill ok' }, 'Fusionné') : h('span', { className: 'pill' }, 'À décider'),
              ),
              h('small', {}, firstLine(agent.objective)),
              h('small', {}, ago(agent.lastActivityAt)),
            );
            return item;
          })
        : [empty('Aucune modification pour l’instant.')]),
    );
    if (!selectedId) return;
    const agent = await attempt(() => call<AgentDetail>('agents.status', { agentId: selectedId }));
    const key = `${agent?.commit}:${agent?.state}:${agent?.mergedCommit}:${agent?.lastTest?.commit}`;
    if (!agent || key === shown) return;
    shown = key;
    if (agent.worktreeRemoved) {
      fill(
        body,
        h(
          'section',
          { className: 'card' },
          h('h2', {}, agent.name),
          h(
            'p',
            {},
            agent.mergedCommit ? 'Modifications fusionnées : ' : 'Worktree nettoyé. La branche reste disponible : ',
            h('code', {}, agent.mergedCommit ?? agent.branch ?? ''),
          ),
        ),
      );
      return;
    }
    const diff = await attempt(() => call<Diff>('agents.diff', { agentId: selectedId, maxBytes: 400_000 }));
    if (diff) fill(body, summary(agent, diff, refresh), diffBlock(diff));
  };
  return {
    element: h(
      'div',
      { className: 'page' },
      heading('Modifications', 'Ce que chaque agent a changé, avant toute fusion.'),
      h('div', { className: 'split' }, side, body),
    ),
    refresh,
  };
}

function testLine(agent: AgentDetail): string {
  if (agent.lastTest?.commit !== agent.commit) return 'Cette version n’a pas été testée.';
  return `Tests ${agent.lastTest.passed ? 'réussis' : 'en échec'} sur cette version (${agent.lastTest.command}).`;
}

function summary(agent: AgentDetail, diff: Diff, refresh: () => Promise<void>): HTMLElement {
  const added = diff.files.reduce((sum, file) => sum + file.additions, 0);
  const removed = diff.files.reduce((sum, file) => sum + file.deletions, 0);
  const confirm = h('div', { className: 'actions' });
  const ask = (): void =>
    fill(
      confirm,
      h('p', {}, 'Fusionner cette version dans la branche ouverte du dépôt ?'),
      button(
        'Oui, fusionner',
        async () => {
          const result = await attempt(
            () => call<{ merged: boolean; reason?: string }>('agents.merge', { agentId: agent.agentId, expectedCommit: diff.commit }),
            '',
          );
          if (result && !result.merged) fill(confirm, h('p', {}, `Fusion impossible : ${result.reason ?? 'conflit'}`));
          await refresh();
        },
        'primary',
      ),
      button('Non', () => confirm.replaceChildren()),
    );
  return h(
    'section',
    { className: 'card' },
    h(
      'div',
      { className: 'page-head' },
      h('h2', {}, `${diff.files.length} fichier(s), +${added} −${removed}`),
      !agent.mergedCommit && diff.conflicts.length === 0 && button('Fusionner', ask, 'primary'),
    ),
    confirm,
    h(
      'p',
      { className: 'muted' },
      'Branche ',
      h('code', {}, agent.branch ?? ''),
      ', version ',
      h('code', {}, diff.commit?.slice(0, 10) ?? ''),
      ', départ ',
      h('code', {}, agent.baseCommit?.slice(0, 10) ?? ''),
    ),
    h('p', {}, testLine(agent)),
    agent.lastTest && h('details', {}, h('summary', {}, 'Sortie des tests'), h('pre', {}, agent.lastTest.output || '(vide)')),
    diff.conflicts.length > 0 &&
      h(
        'div',
        { className: 'card warn' },
        h('h3', {}, 'Conflits avec la branche actuelle'),
        h('ul', { className: 'plain' }, ...diff.conflicts.map((path) => h('li', {}, h('code', {}, path)))),
        h('p', {}, 'Demande à l’agent de les résoudre, ou fais-le toi-même dans son worktree.'),
      ),
    h(
      'ul',
      { className: 'plain' },
      ...diff.files.map((file) => h('li', {}, h('code', {}, file.path), ` +${file.additions} −${file.deletions}`)),
    ),
  );
}

function diffBlock(diff: Diff): HTMLElement {
  const lines = diff.patch.split('\n').map((line) => {
    const kind = /^(diff |index |--- |\+\+\+ )/.test(line)
      ? 'file'
      : line.startsWith('@@')
        ? 'hunk'
        : line.startsWith('+')
          ? 'add'
          : line.startsWith('-')
            ? 'del'
            : null;
    return h('span', { className: kind }, line || ' ');
  });
  return h(
    'div',
    { className: 'body' },
    h('pre', { className: 'diff', tabindex: 0, 'aria-label': 'Diff' }, ...lines),
    diff.truncated && h('p', { className: 'muted' }, 'Diff coupé : il est trop long pour être affiché en entier.'),
  );
}
