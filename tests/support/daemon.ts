import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DaemonClient } from '../../dist/infrastructure/ipc/daemon-client.js';
import { removeDir, tempDir } from './git-repo.ts';

export const CLI = fileURLToPath(new URL('../../dist/presentation/cli/main.js', import.meta.url));
export const FAKE_CODEX = fileURLToPath(new URL('./fake-codex.mjs', import.meta.url));
const exec = promisify(execFile);

export interface TestDaemon {
  dataDir: string;
  client: InstanceType<typeof DaemonClient>;
  call<T = any>(method: string, params?: object): Promise<T>;
  cli(...args: string[]): Promise<string>;
  close(): Promise<void>;
}

/** Vrai daemon compilé, dans un dossier isolé. Seul le moteur Codex est imité. */
export async function startDaemon(settings: object = {}): Promise<TestDaemon> {
  const dataDir = tempDir('orchestrator-daemon-');
  const env = { ...process.env, MCP_ORCHESTRATOR_HOME: dataDir, MCP_ORCHESTRATOR_PORT: '0' };
  process.env.MCP_ORCHESTRATOR_PORT = '0';
  const client = new DaemonClient(dataDir);
  await client.ensureStarted();
  await client.call('settings.update', {
    patch: { providers: { codex: { executable: FAKE_CODEX }, claude: { enabled: false }, opencode: { enabled: false } }, ...settings },
  });
  return {
    dataDir,
    client,
    call: (method, params = {}) => client.call(method, params) as Promise<any>,
    cli: async (...args) => (await exec(process.execPath, [CLI, ...args], { env })).stdout,
    close: async () => {
      await client.stop();
      removeDir(dataDir);
    },
  };
}
