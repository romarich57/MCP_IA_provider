import { AppError } from '../../domain/model/app-error.ts';
import type { DaemonClient } from '../../infrastructure/ipc/daemon-client.ts';
import { NodeProcessManager } from '../../infrastructure/processes/process-manager.ts';
import { printProviders } from './doctor.ts';

const SERVER = ['npx', '-y', 'mcp-agent-orchestrator', 'mcp'];
const NAME = 'orchestrator';

interface Host {
  file: string;
  args: string[];
}

/** Commandes officielles de chaque harnais. Leurs fichiers de configuration ne sont jamais modifiés à la main. */
const HOSTS: Record<string, Host> = {
  claude: { file: 'claude', args: ['mcp', 'add', '--scope', 'user', NAME, '--', ...SERVER] },
  codex: { file: 'codex', args: ['mcp', 'add', NAME, '--', ...SERVER] },
  opencode: { file: 'opencode', args: ['mcp', 'add', NAME, '--global', '--', ...SERVER] },
};
const ANTIGRAVITY = JSON.stringify({ mcpServers: { [NAME]: { command: SERVER[0], args: SERVER.slice(1) } } }, null, 2);

export async function init(client: DaemonClient, host: string | undefined): Promise<void> {
  await client.ensureStarted();
  await printProviders(client, true);
  if (host === 'antigravity') {
    console.log(`\nAjoute ce bloc dans ~/.gemini/config/mcp_config.json :\n${ANTIGRAVITY}`);
    return;
  }
  if (host) {
    const target = HOSTS[host];
    if (!target) throw new AppError('INVALID_INPUT', `Harnais inconnu : ${host}. Choix : ${[...Object.keys(HOSTS), 'antigravity'].join(', ')}`);
    const result = await new NodeProcessManager().run({ file: target.file, args: target.args, timeoutMs: 60_000 });
    if (result.exitCode !== 0) throw new AppError('PROVIDER_UNAVAILABLE', `${target.file} a refusé l'ajout : ${(result.stderr || result.stdout).trim()}`);
    console.log(`\nAjouté à ${host}. Redémarre-le, puis demande par exemple : « Fais coder … par un agent, puis fais-le relire. »`);
    return;
  }
  console.log('\nPour l’ajouter à ton outil, lance l’une de ces commandes :');
  for (const [id, { file, args }] of Object.entries(HOSTS)) console.log(`  ${id.padEnd(9)} ${[file, ...args].join(' ')}`);
  console.log('  antigravity  npx mcp-agent-orchestrator init --host antigravity');
}
