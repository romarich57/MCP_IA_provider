import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { AppError, type AppErrorCode, errorMessage } from '../../domain/model/app-error.ts';
import { readDaemonInfo, type DaemonInfo } from './daemon-file.ts';

const DAEMON_ENTRY = fileURLToPath(new URL('../../daemon/main.js', import.meta.url));
const START_TIMEOUT_MS = 15_000;

/** Client IPC : HTTP local authentifié par un jeton que seul l'utilisateur peut lire. */
export class DaemonClient {
  constructor(private readonly dataDir: string) {}

  info(): DaemonInfo | null {
    return readDaemonInfo(this.dataDir);
  }

  async isReady(): Promise<boolean> {
    const info = this.info();
    if (!info) return false;
    try {
      await this.request(info, 'system.health', {}, AbortSignal.timeout(3000));
      return true;
    } catch {
      return false;
    }
  }

  /** Démarre le daemon s'il ne tourne pas. Il survit à la fermeture de ce processus. */
  async ensureStarted(): Promise<DaemonInfo> {
    const running = this.info();
    if (running && (await this.isReady())) return running;
    const log = openSync(join(this.dataDir, 'daemon.out.log'), 'a', 0o600);
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', DAEMON_ENTRY], {
      cwd: this.dataDir,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', log, log],
      env: { ...process.env, MCP_ORCHESTRATOR_HOME: this.dataDir },
    });
    child.unref();
    closeSync(log);
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await delay(100);
      const info = this.info();
      if (info && (await this.isReady())) return info;
    }
    throw new AppError('DAEMON_ERROR', `Le daemon ne démarre pas. Regarde ${join(this.dataDir, 'daemon.out.log')}`);
  }

  async call(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    return this.request(await this.ensureStarted(), method, params, signal);
  }

  async stop(): Promise<boolean> {
    const info = this.info();
    if (!info) return false;
    await this.request(info, 'shutdown', {}, AbortSignal.timeout(5000));
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (!this.info()) return true;
      await delay(100);
    }
    throw new AppError('DAEMON_ERROR', `Le daemon (PID ${info.pid}) ne s'arrête pas`);
  }

  async request(info: DaemonInfo, method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(`http://127.0.0.1:${info.port}/ipc/${method}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${info.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(params),
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      signal?.throwIfAborted();
      throw new AppError('DAEMON_ERROR', `Daemon injoignable : ${errorMessage(error)}`);
    }
    const body = (await response.json()) as {
      result?: unknown;
      error?: { code: AppErrorCode; message: string; details?: Record<string, unknown> };
    };
    if (body.error) throw new AppError(body.error.code, body.error.message, body.error.details);
    return body.result;
  }
}
