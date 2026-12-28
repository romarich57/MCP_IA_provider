import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { AppError } from '../../domain/model/app-error.ts';
import type { DaemonClient } from '../../infrastructure/ipc/daemon-client.ts';

export async function status(client: DaemonClient): Promise<void> {
  const info = client.info();
  if (!info || !(await client.isReady()))
    return console.log('Aucun daemon actif. Il démarre tout seul au premier appel, ou avec « start ».');
  const health = (await client.call('system.health', {})) as { uptimeSeconds: number; memoryMb: number; version: string };
  const { agents } = (await client.call('agents.list', { activeOnly: true })) as {
    agents: { agentId: string; name: string; provider: string; state: string; objective: string }[];
  };
  console.log(
    `Daemon ${health.version} sur 127.0.0.1:${info.port}, PID ${info.pid}, actif depuis ${health.uptimeSeconds} s, ${health.memoryMb} Mo`,
  );
  if (agents.length === 0) console.log('Aucun agent en cours');
  for (const agent of agents)
    console.log(
      `  ${agent.agentId}  ${agent.name} (${agent.provider})  ${agent.state}  ${agent.objective.split('\n', 1)[0]?.slice(0, 60) ?? ''}`,
    );
}

export async function dashboard(client: DaemonClient, open: boolean): Promise<void> {
  const { url } = (await client.call('dashboard', {})) as { url: string };
  if (open) openBrowser(url);
  console.log(`${open ? 'Si la page ne s’ouvre pas, utilise cette adresse' : 'Adresse'} (valable une minute, une seule fois) :\n${url}`);
}

export async function approve(client: DaemonClient, command: string | undefined, repo: string): Promise<void> {
  if (!command) throw new AppError('INVALID_INPUT', 'Donne la commande entre guillemets, par exemple : approve "npm test"');
  await client.call('commands.approve', { command, repoPath: resolve(repo) });
  console.log(`Commande autorisée pour ${resolve(repo)} : ${command}`);
}

function openBrowser(url: string): void {
  const [file, args]: [string, string[]] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]];
  const child = spawn(file, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => undefined);
  child.unref();
}
