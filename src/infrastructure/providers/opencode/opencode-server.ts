import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { AppError } from '../../../domain/model/app-error.ts';
import type { IKeyValueStore } from '../../../domain/ports/repositories.ts';
import type { ILogger, IProcessManager, RunningProcess } from '../../../domain/ports/services.ts';
import { OpenCodeClient } from './opencode-client.ts';

const PID_KEY = 'opencode.pid';
const START_TIMEOUT_MS = 30_000;

export interface OpenCodeSettings {
  executable: string;
  /** Serveur déjà lancé par l'utilisateur. null : l'orchestrateur démarre le sien. */
  url: string | null;
}

/** Démarre OpenCode Serve à la demande, sur un port libre et avec un mot de passe aléatoire. */
export class OpenCodeServer {
  private process: RunningProcess | null = null;
  private starting: Promise<OpenCodeClient> | null = null;

  constructor(
    private readonly processes: IProcessManager,
    private readonly store: IKeyValueStore,
    private readonly settings: () => OpenCodeSettings,
    private readonly logger: ILogger,
  ) {}

  client(): Promise<OpenCodeClient> {
    const { url } = this.settings();
    if (url) return Promise.resolve(new OpenCodeClient({ url, password: process.env.OPENCODE_SERVER_PASSWORD ?? null }));
    this.starting ??= this.start().catch((error: unknown) => {
      this.starting = null;
      throw error;
    });
    return this.starting;
  }

  get pid(): number | null {
    return this.process?.pid ?? null;
  }

  async stop(): Promise<void> {
    const running = this.process;
    this.process = null;
    this.starting = null;
    await running?.kill();
    this.store.delete(PID_KEY);
  }

  private async start(): Promise<OpenCodeClient> {
    const orphan = this.store.get(PID_KEY);
    if (typeof orphan === 'number') await this.processes.killOrphan(orphan, 'opencode');
    const password = randomBytes(24).toString('base64url');
    const child = await this.processes.start({
      file: this.settings().executable,
      args: ['serve', '--hostname', '127.0.0.1', '--port', '0'],
      cwd: tmpdir(),
      env: { OPENCODE_SERVER_PASSWORD: password, OPENCODE_SERVER_USERNAME: undefined },
    });
    this.process = child;
    this.store.set(PID_KEY, child.pid);
    void child.exit.then(({ code }) => {
      if (this.process !== child) return;
      this.logger.warn('OpenCode Serve s’est arrêté', { code });
      this.process = null;
      this.starting = null;
    });
    const url = await this.waitForAddress(child);
    this.logger.info('OpenCode Serve démarré', { url, pid: child.pid });
    return new OpenCodeClient({ url, password });
  }

  private async waitForAddress(child: RunningProcess): Promise<string> {
    const found = new Promise<string>((resolve, reject) => {
      const read = async (): Promise<void> => {
        // Continuer à lire après l'adresse évite de bloquer le serveur sur un tampon plein.
        for await (const line of child.lines) {
          const match = /listening on (http:\/\/\S+)/.exec(line);
          if (match?.[1]) resolve(match[1]);
        }
        const { stderr } = await child.exit;
        reject(new AppError('PROVIDER_UNAVAILABLE', `OpenCode Serve n'a pas démarré : ${stderr.trim().slice(-500)}`));
      };
      read().catch(reject);
    });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new AppError('PROVIDER_UNAVAILABLE', 'OpenCode Serve ne répond pas')), START_TIMEOUT_MS);
    });
    try {
      return await Promise.race([found, timeout]);
    } catch (error) {
      await child.kill();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
