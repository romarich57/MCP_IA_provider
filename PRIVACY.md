# Confidentialité

L'orchestration est locale. L'orchestrateur n'envoie aucune donnée à ses auteurs et n'a pas de télémétrie.

**En revanche, les moteurs que tu utilises envoient ton code et tes messages à leurs fournisseurs** (OpenAI pour Codex, Anthropic pour Claude Code, ceux que tu as configurés dans OpenCode). Faire relire par Codex du code écrit avec OpenCode le transmet donc aussi à OpenAI. Les conditions et réglages de chaque fournisseur s'appliquent, y compris la télémétrie propre à leurs outils.

## Ce qui est stocké sur ta machine

| Donnée                                           | Durée                             |
| ------------------------------------------------ | --------------------------------- |
| Agents, messages, résultats, workflows, réglages | Jusqu'à la suppression du dossier |
| Événements d'activité                            | 30 jours, réglable                |
| Worktrees propres d'agents terminés              | 14 jours, réglable                |
| Journal du daemon                                | 2 fichiers de 5 Mo au maximum     |

Dossier de données, modifiable avec `MCP_ORCHESTRATOR_HOME` :

- macOS : `~/Library/Application Support/mcp-agent-orchestrator`
- Linux : `~/.local/share/mcp-agent-orchestrator`
- Windows : `%LOCALAPPDATA%\mcp-agent-orchestrator`

Pour tout effacer : fusionne ou récupère le travail utile, lance `mcp-agent-orchestrator stop`, puis supprime ce dossier. Chaque moteur garde aussi son propre historique de sessions, à effacer dans l'outil concerné.
