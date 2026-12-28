# Guide pour contribuer, humains et agents

## Architecture

```text
Claude Code / Codex / OpenCode / Antigravity
        │ stdio (MCP)
serveur MCP, léger et jetable          src/presentation/mcp
        │ HTTP local + jeton (IPC)
daemon                                 src/daemon
  ├─ API et tableau de bord            src/presentation/{api,http,dashboard}
  ├─ agents, messages, workflows       src/application
  └─ SQLite, Git, processus, moteurs   src/infrastructure
```

Les décisions importantes sont dans [`docs/decisions.md`](docs/decisions.md). Les règles de code sont dans [`CODE.md`](CODE.md).

## Ajouter un moteur

1. Écris un `AgentProvider` (`src/domain/ports/provider.ts`) dans `src/infrastructure/providers/<nom>/`.
2. Déclare seulement les capacités que tu as vérifiées sur le vrai outil.
3. Ajoute-le dans `defaultProviders` et ses réglages dans `settings.ts`.
4. Ajoute de vraies lignes de sortie dans `tests/contract`, et le moteur dans `tests/engines`.

## Avant de pousser

```bash
npm run typecheck && npm run lint && npm run format:check && npm test
```

Lance aussi `npm run test:dashboard` si tu touches à l'interface, et `npm run test:engines` si tu touches à un moteur.

## Règles

- Conventional Commits, une branche par sujet, jamais de push direct sur `main`.
- Ne désactive jamais une protection d'un CLI pour faire passer un test.
- N'annonce jamais un test que tu n'as pas exécuté.
- Tout nouveau point d'entrée passe par `src/presentation/api/schemas.ts` et a un test de refus.
- Aucun secret, aucun chemin propre à une machine.
