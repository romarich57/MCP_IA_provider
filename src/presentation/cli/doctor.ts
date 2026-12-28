import { accessSync, constants } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import type { ProviderReport } from '../../application/agents/provider-monitor.ts';
import { errorMessage } from '../../domain/model/app-error.ts';
import type { DaemonClient } from '../../infrastructure/ipc/daemon-client.ts';
import { NodeProcessManager } from '../../infrastructure/processes/process-manager.ts';

type Level = 'ok' | 'attention' | 'erreur';

const MIN_NODE = [22, 13] as const;
const MIN_GIT = [2, 38] as const;

const line = (level: Level, label: string, detail: string): void => console.log(`[${level.padEnd(9)}] ${label.padEnd(12)} ${detail}`);

function atLeast(version: string, [major, minor]: readonly [number, number]): boolean {
  const [a = 0, b = 0] = version.split('.').map(Number);
  return a > major || (a === major && b >= minor);
}

export async function doctor(client: DaemonClient, dataDir: string): Promise<void> {
  const node = process.versions.node;
  line(atLeast(node, MIN_NODE) ? 'ok' : 'erreur', 'Node.js', `${node} (minimum ${MIN_NODE.join('.')}, 24 LTS conseillé)`);
  await checkGit();
  await checkStorage(dataDir);
  try {
    const wasRunning = await client.isReady();
    if (!wasRunning) await checkPort();
    const info = await client.ensureStarted();
    const settings = (await client.call('settings.get', {})) as { port: number };
    line('ok', 'Daemon', `127.0.0.1:${info.port}, PID ${info.pid}${wasRunning ? '' : ', démarré par cette commande'}`);
    if (info.port !== settings.port) line('attention', 'Port', `${settings.port} était occupé, ${info.port} est utilisé`);
    await printProviders(client, true);
  } catch (error) {
    line('erreur', 'Daemon', errorMessage(error));
    process.exitCode = 1;
  }
}

async function checkGit(): Promise<void> {
  try {
    const { stdout } = await new NodeProcessManager().run({ file: 'git', args: ['--version'], timeoutMs: 10_000 });
    const version = /\d+\.\d+(\.\d+)?/.exec(stdout)?.[0] ?? '0.0';
    line(atLeast(version, MIN_GIT) ? 'ok' : 'erreur', 'Git', `${version} (minimum ${MIN_GIT.join('.')})`);
  } catch {
    line('erreur', 'Git', 'introuvable');
  }
}

async function checkStorage(dataDir: string): Promise<void> {
  try {
    accessSync(dataDir, constants.R_OK | constants.W_OK);
    line('ok', 'Stockage', dataDir);
    // Chargé ici seulement : Node 22 affiche un avertissement au premier chargement de SQLite.
    const { DatabaseSync } = await import('node:sqlite');
    const database = new DatabaseSync(join(dataDir, 'orchestrator.db'));
    const result = database.prepare('PRAGMA quick_check').get() as { quick_check: string };
    database.close();
    line(result.quick_check === 'ok' ? 'ok' : 'erreur', 'SQLite', result.quick_check);
  } catch (error) {
    line('erreur', 'Stockage', errorMessage(error));
  }
}

function checkPort(port = 3100): Promise<void> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => {
      line('attention', 'Port', `${port} est occupé : le daemon prendra un autre port`);
      resolve();
    });
    probe.listen(port, '127.0.0.1', () =>
      probe.close(() => {
        line('ok', 'Port', `${port} est libre`);
        resolve();
      }),
    );
  });
}

export async function printProviders(client: DaemonClient, refresh: boolean): Promise<void> {
  const { providers } = (await client.call('providers.list', { refresh })) as { providers: ProviderReport[] };
  for (const provider of providers) {
    if (!provider.enabled) line('attention', provider.name, 'désactivé dans les réglages');
    else if (!provider.detection.installed) line('attention', provider.name, provider.detection.detail ?? 'non installé');
    else if (provider.auth.state === 'unauthenticated')
      line('attention', provider.name, `${provider.detection.version ?? ''}, non connecté. Lance : ${provider.auth.loginCommand}`);
    else
      line(
        provider.auth.state === 'authenticated' ? 'ok' : 'attention',
        provider.name,
        `${provider.detection.version ?? ''}, ${provider.auth.detail}`,
      );
    const missing = Object.entries(provider.capabilities)
      .filter(([, supported]) => !supported)
      .map(([name]) => name.replace('supports', ''));
    if (provider.detection.installed && missing.length > 0) console.log(`${' '.repeat(13)}Non pris en charge : ${missing.join(', ')}`);
  }
}
