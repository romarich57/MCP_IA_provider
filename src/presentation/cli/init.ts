import { AppError } from '../../domain/model/app-error.ts';
import { LAUNCH_COMMAND } from '../../bootstrap/launch-command.ts';
import type { DaemonClient } from '../../infrastructure/ipc/daemon-client.ts';
import { NodeProcessManager } from '../../infrastructure/processes/process-manager.ts';
import { printProviders } from './doctor.ts';

const NAME = 'orchestrator';

interface Host {
  file: string;
  args: string[];
}

/** Commandes officielles de chaque harnais. Leurs fichiers de configuration ne sont jamais modifiés à la main. */
const HOSTS: Record<string, Host> = {
  claude: { file: 'claude', args: ['mcp', 'add', '--scope', 'user', NAME, '--', ...LAUNCH_COMMAND] },
  codex: { file: 'codex', args: ['mcp', 'add', NAME, '--', ...LAUNCH_COMMAND] },
  opencode: { file: 'opencode', args: ['mcp', 'add', NAME, '--', ...LAUNCH_COMMAND] },
};
const ANTIGRAVITY = JSON.stringify({ mcpServers: { [NAME]: { command: LAUNCH_COMMAND[0], args: LAUNCH_COMMAND.slice(1) } } }, null, 2);

export async function init(client: DaemonClient, host: string | undefined): Promise<void> {
  await client.ensureStarted();
  await printProviders(client, true);
  if (host === 'antigravity') {
    console.log(`\nAjoute ce bloc dans ~/.gemini/config/mcp_config.json :\n${ANTIGRAVITY}`);
    return;
  }
  if (host) {
    const target = HOSTS[host];
    if (!target)
      throw new AppError('INVALID_INPUT', `Harnais inconnu : ${host}. Choix : ${[...Object.keys(HOSTS), 'antigravity'].join(', ')}`);
    const processes = new NodeProcessManager();
    // Selon la version, OpenCode écrit par défaut dans la configuration globale ou dans celle du projet.
    const help = host === 'opencode' ? await processes.run({ file: target.file, args: ['mcp', 'add', '--help'], timeoutMs: 60_000 }) : null;
    const args =
      help && (help.stdout + help.stderr).includes('--global')
        ? [...target.args.slice(0, 3), '--global', ...target.args.slice(3)]
        : target.args;
    const result = await processes.run({ file: target.file, args, timeoutMs: 60_000 });
    if (result.exitCode !== 0)
      throw new AppError('PROVIDER_UNAVAILABLE', `${target.file} a refusé l'ajout : ${(result.stderr || result.stdout).trim()}`);
    console.log(`\nAjouté à ${host}. Redémarre-le, puis demande par exemple : « Fais coder … par un agent, puis fais-le relire. »`);
    return;
  }
  console.log('\nPour l’ajouter à ton outil, lance l’une de ces commandes :');
  for (const [id, { file, args }] of Object.entries(HOSTS)) console.log(`  ${id.padEnd(9)} ${[file, ...args].map(quote).join(' ')}`);
  console.log(
    '  Antigravity : relance cette commande avec --host antigravity.\n  Ou laisse-moi le faire : init --host claude, codex ou opencode.',
  );
}

function quote(part: string): string {
  return /\s/.test(part) ? `"${part}"` : part;
}
