import { attempt, call } from './api.ts';
import { button, field, fill, h, heading, select, toggle } from './dom.ts';
import type { Profile, Settings, Target, View } from './types.ts';

const KINDS = [
  ['coder', 'Coder'],
  ['reviewer', 'Relire'],
  ['planner', 'Planifier'],
] as const;
const PROVIDERS = [
  ['', 'Premier moteur disponible'],
  ['opencode', 'OpenCode'],
  ['codex', 'Codex'],
  ['claude', 'Claude Code'],
] as const;

export function profilesView(): View {
  const side = h('div', { className: 'side' });
  const body = h('div', { className: 'body' });
  let settings: Settings | null = null;
  let selected = 'coder';

  const draw = (): void => {
    if (!settings) return;
    const { profiles } = settings;
    fill(
      side,
      ...Object.entries(profiles).map(([key, profile]) => {
        const item = button(
          '',
          () => {
            selected = key;
            draw();
          },
          'item',
        );
        item.setAttribute('aria-pressed', String(key === selected));
        fill(
          item,
          h('b', {}, profile.label),
          h(
            'small',
            {},
            `${profile.primary?.provider ?? 'moteur automatique'}, ${profile.kind === 'coder' ? 'écriture' : 'lecture seule'}`,
          ),
        );
        return item;
      }),
    );
    const profile = profiles[selected];
    if (profile) fill(body, editor(selected, profile, save, Object.keys(profiles).length > 1 ? remove : null));
  };
  const store = async (profiles: Settings['profiles'], message: string): Promise<void> => {
    const saved = await attempt(() => call<Settings>('settings.update', { patch: { profiles } }), message);
    if (saved) settings = saved;
    draw();
  };
  const save = (key: string, profile: Profile): Promise<void> => store({ ...settings?.profiles, [key]: profile }, 'Profil enregistré');
  const remove = (key: string): Promise<void> => {
    const { [key]: _removed, ...rest } = settings?.profiles ?? {};
    selected = Object.keys(rest)[0] ?? '';
    return store(rest, 'Profil supprimé');
  };
  const add = (): Promise<void> => {
    selected = `profil-${Date.now().toString(36)}`;
    return save(selected, {
      label: 'Nouveau profil',
      kind: 'reviewer',
      instructions: '',
      primary: null,
      fallback: [],
      allowCommands: false,
    });
  };
  void attempt(() => call<Settings>('settings.get')).then((loaded) => {
    settings = loaded;
    draw();
  });
  return {
    element: h(
      'div',
      { className: 'page' },
      heading('Profils', 'Des agents à appeler par leur nom dans le chat.', button('Nouveau profil', add, 'primary')),
      h('div', { className: 'split' }, side, body),
    ),
  };
}

function targetInputs(target: Target | null, label: string, optional: string): { element: HTMLElement; read: () => Target | null } {
  const provider = select([['', optional], ...PROVIDERS.slice(1)], target?.provider ?? '');
  const model = h('input', { value: target?.model ?? '', placeholder: 'Modèle par défaut', spellcheck: 'false' });
  return {
    element: h('div', { className: 'grid' }, field(label, provider), field('Modèle', model, 'OpenCode : fournisseur/modèle')),
    read: () => (provider.value ? { provider: provider.value, model: model.value.trim() || null } : null),
  };
}

function editor(
  key: string,
  profile: Profile,
  save: (key: string, profile: Profile) => Promise<void>,
  remove: ((key: string) => Promise<void>) | null,
): HTMLElement {
  const label = h('input', { value: profile.label, maxlength: 60 });
  const instructions = h('textarea', { value: profile.instructions, maxlength: 8000 });
  const primary = targetInputs(profile.primary, 'Moteur', 'Premier moteur disponible');
  const fallback = targetInputs(profile.fallback[0] ?? null, 'Moteur de secours', 'Aucun : attendre');
  let { allowCommands } = profile;
  const commands = h(
    'div',
    { className: 'row' },
    h(
      'div',
      { className: 'grow' },
      'Commandes shell sans bac à sable',
      h('br'),
      h(
        'small',
        {},
        'Avec OpenCode et Claude Code, l’agent pourra lancer des commandes sur ta machine. Codex reste toujours dans son bac à sable.',
      ),
    ),
    toggle('Commandes shell sans bac à sable', allowCommands, (value) => (allowCommands = value)),
  );
  const note = h('small', {});
  const update = (kind: string): void => {
    commands.hidden = kind !== 'coder';
    note.textContent =
      kind === 'coder'
        ? 'Écrit dans son propre worktree. Un worktree sépare le code, mais n’est pas un bac à sable.'
        : 'Toujours en lecture seule. La limite est imposée par le moteur, pas par les consignes.';
  };
  const kind = select(KINDS, profile.kind, update);
  update(profile.kind);
  return h(
    'section',
    { className: 'card' },
    h('div', { className: 'grid' }, field('Nom', label), field('Rôle', kind)),
    note,
    primary.element,
    fallback.element,
    field('Consignes', instructions),
    commands,
    h(
      'div',
      { className: 'actions' },
      button(
        'Enregistrer',
        () => {
          const target = fallback.read();
          return save(key, {
            label: label.value.trim() || profile.label,
            kind: kind.value,
            instructions: instructions.value,
            primary: primary.read(),
            fallback: target ? [target, ...profile.fallback.slice(1)] : [],
            allowCommands: kind.value === 'coder' && allowCommands,
          });
        },
        'primary',
      ),
      remove && !['coder', 'reviewer', 'planner'].includes(key) && button('Supprimer', () => remove(key), 'danger'),
    ),
  );
}
