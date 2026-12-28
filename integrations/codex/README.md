# Codex

```bash
mcp-agent-orchestrator init --host codex
codex mcp list
```

Copie ensuite le contenu de `AGENTS.md` dans celui de ton projet.

Codex peut être à la fois pilote et agent. Quand il est lancé comme agent, l'orchestrateur est désactivé dans sa session : il ne peut pas déléguer à son tour.

Désinstallation : `codex mcp remove orchestrator`, puis `mcp-agent-orchestrator stop`.
