import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createAdaptorServer } from '@hono/node-server';
import { createServices } from '../bootstrap/services.ts';
import { errorMessage } from '../domain/model/app-error.ts';
import { ensureDataDir, resolveDataDir } from '../infrastructure/data-dir.ts';
import { acquireLock, releaseLock, writeDaemonInfo } from '../infrastructure/ipc/daemon-file.ts';
import { ApiDispatcher } from '../presentation/api/dispatcher.ts';
import { createHttpApp } from '../presentation/http/server.ts';

const SWEEP_MS = 6 * 3_600_000;
type Server = ReturnType<typeof createAdaptorServer>;

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

async function main(): Promise<void> {
  const dataDir = ensureDataDir(resolveDataDir());
  if (!acquireLock(dataDir)) {
    console.error('Un daemon utilise déjà ce dossier de données.');
    process.exitCode = 3;
    return;
  }
  const services = createServices({ dataDir });
  const token = randomBytes(32).toString('base64url');
  let port = 0;
  let stopping = false;
  const shutdown = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    services.logger.info('Arrêt du daemon');
    if ('closeAllConnections' in server) server.closeAllConnections();
    server.close();
    try {
      await services.stop();
    } finally {
      releaseLock(dataDir);
      process.exit(0);
    }
  };
  const app = createHttpApp({
    services,
    dispatcher: new ApiDispatcher(services),
    token,
    port: () => port,
    onShutdown: () => void shutdown(),
  });
  const server = createAdaptorServer({ fetch: app.fetch });
  const wanted = Number(process.env.MCP_ORCHESTRATOR_PORT ?? services.settings.get().port);
  port = await listen(server, wanted).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    services.logger.warn('Port occupé, un port libre est utilisé', { wanted });
    return listen(server, 0);
  });
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
  process.on('unhandledRejection', (error) => services.logger.error('Erreur non gérée', { error: errorMessage(error) }));

  await services.start();
  writeDaemonInfo(dataDir, { pid: process.pid, port, token, version: services.info.version });
  services.logger.info('Daemon prêt', { port, pid: process.pid });
  const sweep = (): void =>
    void services.housekeeping
      .sweep()
      .catch((error: unknown) => services.logger.error('Nettoyage impossible', { error: errorMessage(error) }));
  sweep();
  setInterval(sweep, SWEEP_MS).unref();
}

main().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exit(1);
});
