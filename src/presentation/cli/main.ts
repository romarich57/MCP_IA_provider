#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { AppError, errorMessage } from '../../domain/model/app-error.ts';
import { ensureDataDir, resolveDataDir } from '../../infrastructure/data-dir.ts';
import { DaemonClient } from '../../infrastructure/ipc/daemon-client.ts';
import { VERSION } from '../../bootstrap/version.ts';

const HELP = `mcp-agent-orchestrator ${VERSION}

Utilisation : npx mcp-agent-orchestrator <commande>

  init [--host claude|codex|opencode|antigravity]
                       Prépare l'orchestrateur et l'ajoute au harnais choisi
  doctor               Vérifie Node, Git, les moteurs, le daemon et le stockage
  providers list       Liste les moteurs détectés
  providers check      Relance la détection et la vérification de connexion
  start                Démarre le daemon
  status               État du daemon et des agents
  dashboard [--no-open]
                       Ouvre le tableau de bord
  approve "<commande>" [--repo <dossier>]
                       Autorise une commande de test pour un dépôt
  mcp                  Serveur MCP stdio (lancé par le harnais)
  stop                 Arrête le daemon
  test-live [--yes] [--long] [--provider <id>]
                       Test réel avec tes moteurs. Consomme du quota.`;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      host: { type: 'string' },
      repo: { type: 'string' },
      provider: { type: 'string', multiple: true },
      yes: { type: 'boolean' },
      long: { type: 'boolean' },
      'no-open': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  const [command, argument] = positionals;
  if (values.version) return console.log(VERSION);
  if (values.help || !command) return console.log(HELP);

  const dataDir = ensureDataDir(resolveDataDir());
  const client = new DaemonClient(dataDir);
  switch (command) {
    case 'mcp':
      return (await import('../mcp/stdio.ts')).runStdioServer(dataDir);
    case 'init':
      return (await import('./init.ts')).init(client, values.host);
    case 'doctor':
      return (await import('./doctor.ts')).doctor(client, dataDir);
    case 'providers':
      if (argument !== 'list' && argument !== 'check')
        throw new AppError('INVALID_INPUT', 'Utilise « providers list » ou « providers check »');
      return (await import('./doctor.ts')).printProviders(client, argument === 'check');
    case 'start': {
      const info = await client.ensureStarted();
      return console.log(`Daemon actif sur 127.0.0.1:${info.port} (PID ${info.pid})`);
    }
    case 'status':
      return (await import('./daemon-commands.ts')).status(client);
    case 'dashboard':
      return (await import('./daemon-commands.ts')).dashboard(client, !values['no-open']);
    case 'approve':
      return (await import('./daemon-commands.ts')).approve(client, argument, values.repo ?? process.cwd());
    case 'stop':
      return console.log((await client.stop()) ? 'Daemon arrêté' : 'Aucun daemon actif');
    case 'test-live':
      return (await import('./test-live.ts')).testLive(client, {
        yes: values.yes ?? false,
        long: values.long ?? false,
        providers: values.provider ?? [],
      });
    default:
      throw new AppError('INVALID_INPUT', `Commande inconnue : ${command}. Essaie --help.`);
  }
}

main().catch((error: unknown) => {
  console.error(`Erreur : ${errorMessage(error)}`);
  process.exitCode = 1;
});
