# OpenCode

```bash
mcp-agent-orchestrator init --host opencode
opencode mcp list
```

OpenCode peut être à la fois pilote et agent. Une session lancée comme agent ne voit pas les outils de l'orchestrateur.

Pour réutiliser un serveur OpenCode déjà lancé, indique son adresse locale dans le tableau de bord (Providers, Régler). S'il a un mot de passe, définis `OPENCODE_SERVER_PASSWORD` avant de démarrer le daemon.
