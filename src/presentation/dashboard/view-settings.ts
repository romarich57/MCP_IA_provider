import { attempt, call } from './api.ts';
import { button, fill, h, heading, select, toggle } from './dom.ts';
import type { Settings, View } from './types.ts';

type Row = readonly [key: string, label: string, hint: string];

const NUMBERS: readonly (readonly [title: string, rows: readonly Row[]])[] = [
  [
    'Exécution',
    [
      ['maxConcurrentAgents', 'Agents en parallèle', 'Les autres tâches attendent dans la file.'],
      ['maxReviewRounds', 'Relectures par tâche', 'Au-delà, la tâche est signalée comme bloquée.'],
      ['maxRetries', 'Essais par message', 'Après une erreur réseau ou un arrêt du moteur.'],
      ['idleTimeoutMinutes', 'Inactivité maximale, en minutes', 'Un agent muet plus longtemps est arrêté.'],
      ['turnTimeoutMinutes', 'Durée maximale d’un tour, en minutes', ''],
      ['testTimeoutMinutes', 'Durée maximale des tests, en minutes', ''],
      ['quotaRetryMinutes', 'Attente après un quota atteint, en minutes', 'Si aucun moteur de secours n’est configuré.'],
    ],
  ],
  [
    'Stockage',
    [
      ['worktreeRetentionDays', 'Garder les worktrees, en jours', 'Un worktree avec du travail non enregistré n’est jamais supprimé.'],
      ['maxWorktreesMb', 'Espace maximal des worktrees, en Mo', ''],
      ['logRetentionDays', 'Garder l’historique, en jours', ''],
      ['port', 'Port du tableau de bord', 'Pris en compte au prochain démarrage du daemon.'],
    ],
  ],
];

export function settingsView(): View {
  const body = h('div', { className: 'body' });
  const draw = (settings: Settings): void => {
    const pending: Record<string, unknown> = {};
    const row = ([, label, hint]: Row, control: HTMLElement): HTMLElement =>
      h(
        'div',
        { className: 'row' },
        h('div', { className: 'grow' }, label, hint && h('br'), hint && h('small', {}, hint)),
        h('div', { className: 'control' }, control),
      );
    const number = (item: Row): HTMLElement => {
      const input = h('input', { type: 'number', step: 'any', value: String(settings[item[0]]), 'aria-label': item[1] });
      input.addEventListener('change', () => (pending[item[0]] = Number(input.value)));
      return row(item, input);
    };
    const flag = (item: Row): HTMLElement =>
      row(
        item,
        toggle(item[1], settings[item[0]] === true, (value) => (pending[item[0]] = value)),
      );
    const merge = select(
      [
        ['chat', 'Dans le chat ou ici'],
        ['dashboard', 'Seulement ici'],
      ],
      String(settings.mergeApproval),
      (value) => (pending.mergeApproval = value),
    );
    merge.setAttribute('aria-label', 'Accord avant une fusion');
    fill(
      body,
      ...NUMBERS.map(([title, rows]) => h('section', {}, h('h2', {}, title), h('div', { className: 'card rows' }, ...rows.map(number)))),
      h(
        'section',
        {},
        h('h2', {}, 'Fusion et accès'),
        h(
          'div',
          { className: 'card rows' },
          row(['', 'Accord avant une fusion', 'Où tu peux donner ton accord.'], merge),
          flag([
            'allowAutoMerge',
            'Autoriser la fusion automatique',
            'Seulement pour un workflow qui la demande, après des tests réussis.',
          ]),
          flag(['removeWorktreeAfterMerge', 'Supprimer le worktree après une fusion', '']),
          flag(['mcpHttp', 'Serveur MCP par HTTP local', 'En plus de stdio. Demande le jeton du daemon.']),
        ),
      ),
      h(
        'div',
        {},
        button(
          'Enregistrer',
          async () => {
            const saved = await attempt(() => call<Settings>('settings.update', { patch: pending }), 'Réglages enregistrés');
            if (saved) draw(saved);
          },
          'primary',
        ),
      ),
      commandsCard(),
    );
  };
  void attempt(() => call<Settings>('settings.get')).then((settings) => settings && draw(settings));
  return {
    element: h(
      'div',
      { className: 'page' },
      heading('Réglages', 'Les limites et les garde-fous de tous les agents. Le modèle principal peut les lire, pas les modifier.'),
      body,
    ),
  };
}

function commandsCard(): HTMLElement {
  const list = h('div', { className: 'card rows' });
  const load = async (): Promise<void> => {
    const result = await attempt(() => call<{ commands: { repoPath: string; command: string }[] }>('commands.list'));
    if (!result) return;
    fill(
      list,
      ...(result.commands.length > 0
        ? result.commands.map(({ repoPath, command }) =>
            h(
              'div',
              { className: 'row' },
              h('div', { className: 'grow' }, h('code', {}, command), h('br'), h('small', {}, repoPath)),
              button('Retirer', async () => {
                await attempt(() => call('commands.revoke', { repoPath, command }), 'Autorisation retirée');
                await load();
              }),
            ),
          )
        : [
            h(
              'div',
              { className: 'row' },
              h('span', { className: 'muted' }, 'Aucune commande autorisée. L’accord est demandé au premier lancement.'),
            ),
          ]),
    );
  };
  void load();
  return h('section', {}, h('h2', {}, 'Commandes autorisées'), list);
}
