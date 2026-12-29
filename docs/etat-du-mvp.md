# État du MVP (0.1.0)

Vérifié le 29 décembre 2026. La CI lance tous les tests sous Linux, macOS et Windows ; seul celui du navigateur tourne sous Linux uniquement. Versions relevées sous Linux : Node.js 22.24, codex-cli 0.180.0, Claude Code 2.1.358 et OpenCode 1.19.6.

## Niveaux de preuve

| Niveau                               | Ce qui est vrai                      | Ce qui est factice          |
| ------------------------------------ | ------------------------------------ | --------------------------- |
| `npm test`, `npm run test:dashboard` | daemon, MCP, SQLite, Git, navigateur | le moteur (imite Codex)     |
| `npm run test:engines`               | les trois CLIs officiels en plus     | le modèle, un serveur local |
| `mcp-agent-orchestrator test-live`   | tout                                 | rien                        |

**`test-live` n'a pas été exécuté** : aucun compte n'était disponible pendant le développement. La qualité du travail de vrais modèles, et leur respect du format de réponse, restent donc à vérifier. C'est le premier test à faire :

```bash
mcp-agent-orchestrator test-live          # une tâche et une correction par moteur, puis une relecture croisée
mcp-agent-orchestrator test-live --long   # dix corrections de suite dans la même session
```

## Vérifié avec les vrais CLIs et un modèle factice

- OpenCode, Codex et Claude Code exécutent une tâche dans leur worktree et gardent leur session pour les corrections.
- La lecture seule bloque réellement l'écriture, et l'arrêt fonctionne, pour les trois.
- OpenCode pose une question et reçoit la réponse dans le même tour.
- Claude Code, Codex et OpenCode, en pilotes, lancent un agent d'un autre moteur par MCP.
- Un agent Codex ou OpenCode ne voit pas l'orchestrateur, même déclaré dans sa configuration.
- Un workflow complet : plan par Claude Code, code par OpenCode, relecture par Codex, correction, tests, accord, fusion.
- La reprise d'un workflow après l'arrêt du daemon, sans second agent.
- Dix échanges alternés entre Codex et OpenCode, dans l'ordre et sans perte.

## Vérifié avec le moteur imité

Arrêt brutal du daemon, moteur orphelin, réessais, abandon, quota, moteur de secours, limite de parallélisme, pause, interruption, conflits Git, refus de fusion, accès HTTP non autorisés, reprise du flux d'événements, et tout le tableau de bord.

## Mesures

| Mesure (`npm run bench`)                  | Résultat | Objectif  |
| ----------------------------------------- | -------- | --------- |
| Démarrage du daemon                       | 240 ms   | < 3000 ms |
| Mémoire au repos                          | 84 Mo    | < 150 Mo  |
| Processeur au repos                       | 0,5 %    | faible    |
| Événement interne, enregistrement compris | 0,02 ms  | < 100 ms  |
| Ressources du tableau de bord             | 57 Ko    | < 500 Ko  |

La consommation des moteurs s'ajoute à ces chiffres.

## Non fait ou non vérifié

- Antigravity : configuration fournie d'après sa documentation, jamais lancée.
- Pas de clé API dans le trousseau du système : l'orchestrateur n'en a pas besoin, chaque moteur gère les siennes.
- Codex et Claude Code ne donnent pas la liste de leurs modèles : le nom est à saisir.
- L'heure de reprise d'un quota est lue quand Codex ou Claude Code l'annonce. Ces messages ont été reproduits dans les tests, pas observés sur un vrai compte. Sinon, l'attente est fixe : 30 minutes par défaut.
- Codex a ses propres outils `spawn_agent`. En cas de confusion, demande explicitement « avec l'orchestrateur ».
- Rien n'est publié sur npm ni sur le MCP Registry.

## Suite proposée

1. Lancer `test-live` avec de vrais comptes et ajuster les consignes selon les résultats.
2. Utiliser les tâches MCP pour que Claude Code reçoive le résultat sans rappeler `wait_for_agent`.
3. Proposer un bac à sable pour les tests.
4. Publier sur npm, puis sur le MCP Registry.
