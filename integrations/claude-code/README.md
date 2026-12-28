# Claude Code

Ce plugin permet à Claude Code de confier du code, une relecture ou un plan à un autre agent installé sur ta machine : OpenCode, Codex ou une autre session Claude Code. Chaque agent travaille dans son propre worktree Git, et rien n'est fusionné sans ton accord.

Installe d'abord le paquet (voir le README principal), puis choisis une méthode.

**Serveur MCP seul :**

```bash
mcp-agent-orchestrator init --host claude
claude mcp list
```

**Plugin, avec la skill de délégation :**

```bash
claude --plugin-dir ./integrations/claude-code
```

Désinstallation : `claude mcp remove --scope user orchestrator`, puis `mcp-agent-orchestrator stop`.
