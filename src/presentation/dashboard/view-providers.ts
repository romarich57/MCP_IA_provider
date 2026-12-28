import { attempt, call } from './api.ts';
import { button, empty, field, fill, h, heading, toggle } from './dom.ts';
import type { ProviderView, Settings, View } from './types.ts';

const CAPABILITIES: Record<string, string> = {
  supportsSessionResume: 'Reprise de session',
  supportsStreaming: 'Suivi en direct',
  supportsCancellation: 'Arrêt',
  supportsModelSelection: 'Choix du modèle',
  supportsReadOnlyMode: 'Lecture seule imposée',
  supportsAuthStatus: 'État de connexion',
  supportsInteractiveInput: 'Réponse sans finir le tour',
};

export function providersView(): View {
  const list = h('section', { className: 'card rows' }, empty('Détection en cours…'));
  const opened = new Set<string>();
  const load = async (refresh: boolean): Promise<void> => {
    const [result, settings] = await Promise.all([
      attempt(() => call<{ providers: ProviderView[] }>('providers.list', { refresh })),
      attempt(() => call<Settings>('settings.get')),
    ]);
    if (!result || !settings) return;
    fill(list, ...result.providers.map((provider) => providerRow(provider, settings, opened, load)));
  };
  void load(false);
  return {
    element: h(
      'div',
      { className: 'page' },
      heading(
        'Providers',
        'Les moteurs qui exécutent tes agents sur cette machine.',
        button('Vérifier à nouveau', () => load(true)),
      ),
      list,
      h(
        'p',
        { className: 'muted' },
        'La connexion se fait dans chaque outil officiel. Aucun identifiant n’est demandé ni lu ici. Gemini et les autres modèles passent par OpenCode.',
      ),
    ),
  };
}

function statusOf(provider: ProviderView): HTMLElement {
  if (!provider.enabled) return h('span', { className: 'pill' }, 'Désactivé');
  if (!provider.detection.installed) return h('span', { className: 'pill' }, 'Non installé');
  if (provider.auth.state === 'authenticated') return h('span', { className: 'pill ok' }, 'Prêt');
  return h('span', { className: 'pill warn' }, provider.auth.state === 'unauthenticated' ? 'Non connecté' : 'Connexion non vérifiée');
}

function providerRow(
  provider: ProviderView,
  settings: Settings,
  opened: Set<string>,
  load: (refresh: boolean) => Promise<void>,
): HTMLElement {
  const config = settings.providers[provider.id];
  if (!config) return h('div', { className: 'row' }, provider.name);
  const save = async (change: object): Promise<void> => {
    await attempt(
      () => call('settings.update', { patch: { providers: { ...settings.providers, [provider.id]: { ...config, ...change } } } }),
      'Enregistré',
    );
    await load(true);
  };
  const executable = h('input', { value: config.executable, spellcheck: 'false' });
  const url = h('input', { value: config.url ?? '', placeholder: 'http://127.0.0.1:4096', spellcheck: 'false' });
  const details = h(
    'div',
    { className: 'card nested', hidden: !opened.has(provider.id) },
    h(
      'div',
      { className: 'grid' },
      field('Exécutable', executable),
      'url' in config && field('Serveur déjà lancé', url, 'Vide : l’orchestrateur démarre le sien.'),
    ),
    h(
      'div',
      { className: 'row' },
      h(
        'div',
        { className: 'grow' },
        'Ignorer la vérification de connexion',
        h('br'),
        h('small', {}, 'Pour un moteur relié à un fournisseur personnalisé.'),
      ),
      toggle('Ignorer la vérification de connexion', config.skipAuthCheck, (skipAuthCheck) => void save({ skipAuthCheck })),
    ),
    h(
      'p',
      {},
      h('b', {}, 'Capacités : '),
      Object.entries(provider.capabilities)
        .map(([key, supported]) => `${CAPABILITIES[key] ?? key} (${supported ? 'oui' : 'non'})`)
        .join(', '),
    ),
    h(
      'p',
      {},
      h('b', {}, 'Modèles : '),
      provider.models.length > 0
        ? `${provider.models.slice(0, 12).join(', ')}${provider.models.length > 12 ? `, et ${provider.models.length - 12} autres` : ''}`
        : 'ce moteur n’en donne pas la liste',
    ),
    h(
      'div',
      {},
      button(
        'Enregistrer',
        () =>
          save({ executable: executable.value.trim() || config.executable, ...('url' in config ? { url: url.value.trim() || null } : {}) }),
        'primary',
      ),
    ),
  );
  const flip = button(opened.has(provider.id) ? 'Fermer' : 'Régler', () => {
    if (!opened.delete(provider.id)) opened.add(provider.id);
    details.hidden = !opened.has(provider.id);
    flip.textContent = details.hidden ? 'Régler' : 'Fermer';
  });
  const detail =
    provider.auth.state === 'unauthenticated'
      ? h('p', { className: 'muted' }, 'Lance dans ton terminal : ', h('code', {}, provider.auth.loginCommand ?? ''))
      : h(
          'p',
          { className: 'muted' },
          [provider.detection.version, provider.detection.installed ? provider.auth.detail : provider.detection.detail]
            .filter(Boolean)
            .join(', '),
        );
  return h(
    'div',
    { className: 'row' },
    h('div', { className: 'grow' }, h('div', { className: 'actions' }, h('h2', {}, provider.name), statusOf(provider)), detail),
    flip,
    toggle(`Activer ${provider.name}`, config.enabled, (enabled) => void save({ enabled })),
    details,
  );
}
