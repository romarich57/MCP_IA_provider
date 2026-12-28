# MCP Agent Orchestrator

Depuis le chat de Claude Code, Codex, OpenCode ou Antigravity, confie du travail à de **vrais agents installés sur ta machine** : OpenCode, Codex et Claude Code.

> « Fais coder la page de connexion par Développeur, puis fais-la relire par Relecteur. »

- Chaque développeur travaille dans son propre **worktree Git**. Rien n'est fusionné sans ton accord.
- Les agents gardent leur **session** : tu peux leur envoyer autant de corrections que tu veux.
- Un **daemon local** continue le travail même si tu fermes ton outil de chat.
- Un **tableau de bord** montre les agents, leurs messages, leurs diffs et les réglages.
- Aucun serveur distant, aucune télémétrie. Tes abonnements restent gérés par les outils officiels.

## Installation

Il faut Node.js 22.13 ou plus récent (24 LTS conseillé), Git 2.38 ou plus récent, et au moins un moteur **installé et connecté** :

| Moteur      | Connexion             |
| ----------- | --------------------- |
| OpenCode    | `opencode auth login` |
| Codex       | `codex login`         |
| Claude Code | `claude auth login`   |

Le paquet n'est pas encore publié sur npm. Installe-le depuis GitHub :

```bash
npm install -g github:romarich57/MCP_IA_provider
mcp-agent-orchestrator doctor
```

Ajoute-le ensuite à ton outil de chat, puis redémarre celui-ci :

```bash
mcp-agent-orchestrator init --host claude       # ou codex, opencode, antigravity
```

Les détails et la désinstallation sont dans [`integrations/`](integrations).

## Utilisation

Demande simplement dans le chat. Le modèle principal dispose de 16 outils MCP :

| Pour                    | Outils                                                                                        |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| Piloter un agent        | `list_agents`, `spawn_agent`, `send_message`, `wait_for_agent`, `get_status`, `cancel_agent`  |
| Lire et intégrer        | `get_diff`, `run_tests`, `merge_agent`, `get_messages`, `list_sessions`                       |
| Lancer une boucle seule | `run_workflow`, `get_workflow_status`, `pause_workflow`, `resume_workflow`, `cancel_workflow` |

Ouvre le tableau de bord à tout moment :

```bash
mcp-agent-orchestrator dashboard
```

### Profils

Trois profils existent dès le départ : **Développeur**, **Relecteur** et **Planificateur**. Dans le tableau de bord, choisis pour chacun le moteur, le modèle, les consignes et un moteur de secours. Sans choix, le premier moteur disponible est utilisé, et le relecteur évite si possible celui du développeur.

### Workflows

`full-cycle` planifie, développe, teste, relit, corrige et valide. `code-and-review` fait la même chose pour une seule tâche. Tu peux ajouter les tiens dans `.orchestrator/workflows/*.yaml` : voir [`docs/workflows.md`](docs/workflows.md).

Une commande de test (par exemple `npm test`) demande ton accord la première fois. Sans commande de test, rien n'est annoncé comme testé.

## Commandes

```text
init [--host <outil>]   doctor   providers list|check   start   status   stop
dashboard [--no-open]   approve "<commande>" [--repo <dossier>]   mcp   test-live [--yes] [--long]
```

`test-live` lance de vrais agents avec tes comptes, et **consomme ton quota**. Il demande confirmation.

## Limites à connaître

- Un worktree sépare le code. **Ce n'est pas un bac à sable** : voir [SECURITY.md](SECURITY.md).
- Un agent part du dernier commit. Il ne voit pas tes modifications non enregistrées.
- Codex et Claude Code ne reçoivent un message qu'à la fin de leur tour. `interrupt: true` coupe le tour en cours. OpenCode accepte une réponse à sa question sans finir son tour.
- Le serveur ne peut pas réveiller le modèle principal. Celui-ci attend avec `wait_for_agent`, ou lit les événements avec `get_messages`.
- Le quota restant n'est jamais affiché, car les moteurs ne le donnent pas de façon fiable.
- Gemini passe par OpenCode. Antigravity sert seulement de pilote, et n'a pas été testé.

Pour la liste complète et l'état des tests, voir [`docs/etat-du-mvp.md`](docs/etat-du-mvp.md).

## Développement

```bash
npm ci
npm test                 # unitaires, contrats, intégration, sécurité
npm run test:dashboard   # navigateur (npx playwright install chromium)
npm run test:engines     # vrais CLIs face à un modèle factice local, sans compte
npm run bench
```

Voir [AGENTS.md](AGENTS.md) et [CODE.md](CODE.md). Licence MIT.
