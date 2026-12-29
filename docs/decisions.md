# Décisions d'architecture

1. **Un daemon séparé du serveur MCP.** Un harnais arrête son serveur stdio en se fermant. Le serveur MCP n'est donc qu'un relais ; tout l'état vit dans le daemon, démarré au premier appel.
2. **IPC par HTTP local avec jeton.** Un seul serveur sert l'IPC et le tableau de bord, avec le même contrat Zod, sur tous les systèmes.
3. **Un bloc de fin de tour plutôt que les options de schéma des CLIs.** Le même format marche pour les trois moteurs. S'il manque, le texte brut est gardé et signalé, et un verdict absent n'est jamais deviné.
4. **« Reçu » ne veut pas dire « fait ».** Un message est `DELIVERED` quand le moteur confirme la session. Après une coupure, un message reçu n'est pas renvoyé : la session reprend avec une consigne de continuation qui répète la mission, car un moteur peut créer sa session avant d'avoir lu le message. L'exécution exactement une fois n'est pas garantie, car aucun moteur ne la permet.
5. **Les moteurs orphelins sont arrêtés avant toute reprise.** Le PID est enregistré, et la ligne de commande vérifiée pour ne pas tuer un autre programme.
6. **L'orchestrateur fait les commits.** Le bac à sable de Codex ne peut pas écrire dans le `.git` partagé d'un worktree. Hooks et signature sont désactivés, car un agent peut avoir écrit un hook.
7. **Un relecteur reçoit une copie du commit exact, avec le diff.** Il ne peut pas relire une autre version, et `validate` compare les commits.
8. **Fusion avec `--no-ff`, après une détection de conflits par `git merge-tree`.** Les conflits sont vus sans toucher à ton dossier, et Git refuse d'écraser des modifications en cours.
9. **Pas de réglages de projet pour les agents Claude Code** (`--setting-sources user`). `claude -p` exécuterait les hooks du dépôt, qu'un agent peut avoir modifiés.
10. **OpenCode Serve privé**, sur un port libre et avec un mot de passe aléatoire. Un serveur déjà lancé n'est utilisé que si tu donnes son adresse.
11. **TypeScript 6 et Hono 4.** `typescript-eslint` ne prend pas encore en charge TypeScript 7, et le SDK MCP dépend de Hono 4.
12. **Pas d'adaptateur Gemini.** Une API de génération n'est pas un agent ; Gemini est accessible par OpenCode.
