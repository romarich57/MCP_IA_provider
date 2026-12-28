# Règles de code

- **TypeScript strict.** Pas de `any` dans `src/`. Les données externes (IPC, YAML, sorties des moteurs) sont validées ou lues prudemment.
- **400 lignes maximum par fichier.** Une classe a une seule responsabilité.
- **Sens des dépendances** : `presentation → application → domain`, et `infrastructure → domain`. Le domaine n'importe aucun paquet. `npm run lint` le vérifie, ainsi que l'absence de cycles.
- **Injection explicite.** Les implémentations sont choisies dans `src/bootstrap/services.ts`, et seulement là.
- **États et événements** : unions discriminées. Toute transition d'agent passe par `AgentStore.transition`.
- **Erreurs** : `AppError` avec un code pour un cas attendu. Une erreur de moteur est classée par `classifyProviderError`.
- **Processus** : jamais de `shell: true`. Toute opération longue accepte un `AbortSignal`.
- **stdout** est réservé au protocole MCP. ESLint interdit `console` hors de la CLI.
- **Noms** en anglais, commentaires et textes visibles en français. Un commentaire explique une raison, pas ce que dit déjà le code.
- **Dépendances** : une justification par ajout. Aujourd'hui : SDK MCP, Hono et son adaptateur Node (HTTP), Zod (validation), YAML (workflows), cross-spawn (scripts `.cmd` de Windows sans shell).
- **Tests** : chaque comportement critique a le sien. Un test avec un faux moteur ne prouve pas qu'un vrai moteur fonctionne : il faut le dire.
