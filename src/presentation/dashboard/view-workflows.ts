import { attempt, call, notify, type ApiError } from './api.ts';
import { button, empty, field, fill, h, heading, select } from './dom.ts';
import { ago, firstLine, pill } from './format.ts';
import type { View, WorkflowView } from './types.ts';

interface Status extends WorkflowView {
  questions: { agentId: string; name: string; question: string }[];
}

export function workflowsView(selectedId: string): View {
  const side = h('div', { className: 'side' }, empty('Chargement…'));
  const body = h('div', { className: 'body' }, empty('Choisis un workflow pour suivre ses étapes.'));
  const form = h('div', {});
  const refresh = async (): Promise<void> => {
    const result = await attempt(() => call<{ workflows: WorkflowView[] }>('workflows.list', { limit: 50 }));
    if (!result) return;
    fill(
      side,
      ...(result.workflows.length > 0
        ? result.workflows.map((run) => {
            const item = button('', () => (location.hash = `#/workflows/${run.workflowId}`), 'item');
            item.setAttribute('aria-pressed', String(run.workflowId === selectedId));
            fill(
              item,
              h('span', { className: 'head' }, h('b', {}, run.name), pill(run.state)),
              h('small', {}, firstLine(run.objective)),
              h('small', {}, ago(run.createdAt)),
            );
            return item;
          })
        : [empty('Aucun workflow lancé.')]),
    );
    if (!selectedId) return;
    const status = await attempt(() => call<Status>('workflows.status', { workflowId: selectedId }));
    if (status) fill(body, detail(status, refresh));
  };
  return {
    element: h(
      'div',
      { className: 'page' },
      heading(
        'Workflows',
        'Des boucles qui continuent même quand ton outil de chat est fermé.',
        button(
          'Lancer un workflow',
          () =>
            fill(
              form,
              startForm(() => form.replaceChildren()),
            ),
          'primary',
        ),
      ),
      form,
      h('div', { className: 'split' }, side, body),
    ),
    refresh,
  };
}

function detail(run: Status, refresh: () => Promise<void>): HTMLElement {
  const act = (method: string, done: string) => async (): Promise<void> => {
    await attempt(() => call(method, { workflowId: run.workflowId }), done);
    await refresh();
  };
  return h(
    'section',
    { className: 'card' },
    h(
      'div',
      { className: 'page-head' },
      h('div', { className: 'actions' }, h('h2', {}, run.name), pill(run.state)),
      h(
        'div',
        { className: 'actions' },
        run.state === 'RUNNING' && button('Pause', act('workflows.pause', 'Aucune nouvelle étape ne démarrera')),
        run.state === 'PAUSED' && button('Reprendre', act('workflows.resume', 'Workflow repris'), 'primary'),
        ['FAILED', 'COMPLETED_WITH_ISSUES'].includes(run.state) &&
          button('Réessayer ce qui bloque', act('workflows.resume', 'Workflow relancé')),
        ['RUNNING', 'PAUSED', 'WAITING_APPROVAL'].includes(run.state) &&
          button('Annuler', act('workflows.cancel', 'Workflow annulé'), 'danger'),
      ),
    ),
    h('p', { className: 'text' }, run.objective),
    h(
      'p',
      { className: 'muted' },
      h('code', {}, run.repoPath),
      run.testCommand ? `, tests : ${run.testCommand}` : ', aucune commande de test',
    ),
    run.error && h('div', { className: 'card warn' }, h('p', { className: 'text' }, run.error)),
    ...run.questions.map((question) =>
      h(
        'div',
        { className: 'card warn' },
        h('h3', {}, `${question.name} attend une réponse`),
        h('p', { className: 'text' }, question.question),
        h('div', {}, h('a', { href: `#/agents/${question.agentId}` }, 'Répondre')),
      ),
    ),
    run.plan && h('p', {}, 'Planification ', pill(run.plan.status)),
    ...run.tasks.map((task) =>
      h(
        'article',
        { className: 'message' },
        h(
          'div',
          { className: 'page-head' },
          h('h3', {}, task.title),
          h('div', { className: 'actions' }, task.tested && h('span', { className: 'pill ok' }, 'Testée'), pill(task.status)),
        ),
        h('ol', { className: 'steps' }, ...task.steps.map((step) => h('li', {}, step.id, pill(step.status)))),
        h(
          'p',
          { className: 'muted' },
          `Tour ${task.round}. `,
          task.coderId && h('a', { href: `#/agents/${task.coderId}` }, 'Voir l’agent'),
          task.status === 'waiting_approval' && ' · ',
          task.status === 'waiting_approval' && h('a', { href: `#/modifications/${task.coderId ?? ''}` }, 'Relire et fusionner'),
        ),
        task.issues.length > 0 && h('ul', { className: 'plain' }, ...task.issues.map((issue) => h('li', { className: 'text' }, issue))),
      ),
    ),
  );
}

function startForm(close: () => void): HTMLElement {
  const name = select(
    [
      ['full-cycle', 'full-cycle'],
      ['code-and-review', 'code-and-review'],
    ],
    'full-cycle',
  );
  const repo = h('input', { value: localStorage.getItem('repo') ?? '', placeholder: '/chemin/du/depot', spellcheck: 'false' });
  const test = h('input', { value: localStorage.getItem('test') ?? '', placeholder: 'npm test', spellcheck: 'false' });
  const setup = h('input', { value: localStorage.getItem('setup') ?? '', placeholder: 'npm ci', spellcheck: 'false' });
  const objective = h('textarea', {});
  const approval = h('div', {});
  const loadCatalog = async (): Promise<void> => {
    const result = await call<{ workflows: { name: string; description: string; error: string | null }[] }>(
      'workflows.catalog',
      repo.value.trim() ? { repoPath: repo.value.trim() } : {},
    ).catch(() => null);
    if (!result) return;
    const chosen = name.value;
    fill(name, ...result.workflows.filter((item) => !item.error).map((item) => h('option', { value: item.name }, item.name)));
    if ([...name.options].some((option) => option.value === chosen)) name.value = chosen;
  };
  repo.addEventListener('change', () => void loadCatalog());
  void loadCatalog();
  const start = async (): Promise<void> => {
    try {
      const run = await call<WorkflowView>('workflows.start', {
        workflow: name.value,
        repoPath: repo.value.trim(),
        objective: objective.value,
        testCommand: test.value.trim() || null,
        setupCommand: setup.value.trim() || null,
      });
      for (const [key, input] of [
        ['repo', repo],
        ['test', test],
        ['setup', setup],
      ] as const)
        localStorage.setItem(key, input.value.trim());
      location.hash = `#/workflows/${run.workflowId}`;
    } catch (error) {
      const { code, details, message } = error as ApiError;
      if (code !== 'APPROVAL_REQUIRED' || details?.kind !== 'command') return notify(message, 'error');
      const { command, repoPath } = details as { command: string; repoPath: string };
      fill(
        approval,
        h(
          'div',
          { className: 'card warn' },
          h('h3', {}, 'Autoriser cette commande sur ta machine ?'),
          h('pre', {}, command),
          h('p', {}, 'Dans ', h('code', {}, repoPath), '. Elle sera aussi autorisée la prochaine fois.'),
          h(
            'div',
            { className: 'actions' },
            button(
              'Autoriser et lancer',
              async () => {
                if (!(await attempt(() => call('commands.approve', { command, repoPath })))) return;
                approval.replaceChildren();
                await start();
              },
              'primary',
            ),
            button('Refuser', () => approval.replaceChildren()),
          ),
        ),
      );
    }
  };
  return h(
    'section',
    { className: 'card' },
    h('h2', {}, 'Lancer un workflow'),
    h('div', { className: 'grid' }, field('Workflow', name), field('Dépôt Git', repo)),
    field('Objectif', objective),
    h(
      'div',
      { className: 'grid' },
      field('Commande de test', test, 'Vide : rien ne sera annoncé comme testé.'),
      field('Préparation', setup, 'Un worktree neuf n’a pas de dépendances installées.'),
    ),
    approval,
    h('div', { className: 'actions' }, button('Lancer', start, 'primary'), button('Fermer', close)),
  );
}
