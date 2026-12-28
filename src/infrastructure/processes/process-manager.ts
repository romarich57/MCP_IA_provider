import type { ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { spawn } from 'cross-spawn';
import { AppError } from '../../domain/model/app-error.ts';
import type { CommandResult, CommandSpec, IProcessManager, RunningProcess } from '../../domain/ports/services.ts';
import { commandLineOf, isAlive, killTree } from './process-tree.ts';

const MAX_CAPTURE = 256 * 1024;

/** Variable qui signale à notre serveur MCP qu'il est lancé par un sous-agent. */
export const AGENT_MARKER = 'MCP_ORCHESTRATOR_AGENT';

function tail(current: string, chunk: string): string {
  const next = current + chunk;
  return next.length > MAX_CAPTURE ? next.slice(-MAX_CAPTURE) : next;
}

/** Lance les commandes sans shell. cross-spawn gère les scripts `.cmd` de Windows sans interpolation. */
export class NodeProcessManager implements IProcessManager {
  private readonly children = new Map<number, ChildProcess>();

  constructor(private readonly maxProcesses = 24) {}

  async run(spec: CommandSpec): Promise<CommandResult> {
    const child = await this.spawnChild(spec);
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => (stdout = tail(stdout, chunk)));
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => (stderr = tail(stderr, chunk)));
    const timer = spec.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          void killTree(child);
        }, spec.timeoutMs)
      : null;
    const exitCode = await new Promise<number | null>((resolve) => child.once('close', (code) => resolve(code)));
    if (timer) clearTimeout(timer);
    return { exitCode, stdout, stderr, timedOut };
  }

  async start(spec: CommandSpec): Promise<RunningProcess> {
    const child = await this.spawnChild(spec);
    if (!child.stdout || child.pid === undefined) throw new AppError('PROVIDER_UNAVAILABLE', `${spec.file} n'a pas démarré`);
    let stderr = '';
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => (stderr = tail(stderr, chunk)));
    const exit = new Promise<{ code: number | null; stderr: string }>((resolve) => {
      child.once('close', (code) => resolve({ code, stderr }));
    });
    return { pid: child.pid, lines: createInterface({ input: child.stdout, crlfDelay: Infinity }), exit, kill: () => killTree(child) };
  }

  async killOrphan(pid: number, marker: string): Promise<boolean> {
    if (!isAlive(pid)) return false;
    // Le numéro a pu être réattribué : ne tuer que si la ligne de commande correspond.
    const command = await commandLineOf(pid);
    if (!command?.toLowerCase().includes(marker.toLowerCase())) return false;
    await killTree({ pid });
    return true;
  }

  managedPids(): number[] {
    return [...this.children.keys()];
  }

  async killAll(): Promise<void> {
    await Promise.all([...this.children.values()].map((child) => killTree(child)));
  }

  private async spawnChild(spec: CommandSpec): Promise<ChildProcess> {
    if (this.children.size >= this.maxProcesses) throw new AppError('LIMIT_EXCEEDED', 'Trop de processus en cours');
    spec.signal?.throwIfAborted();
    const child = spawn(spec.file, [...spec.args], {
      cwd: spec.cwd,
      env: { ...process.env, [AGENT_MARKER]: '1', ...spec.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
      // Un groupe de processus par agent, pour arrêter aussi ses enfants.
      detached: process.platform !== 'win32',
    });
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', (error) => reject(new AppError('PROVIDER_UNAVAILABLE', `${spec.file} : ${error.message}`)));
    });
    const pid = child.pid;
    if (pid !== undefined) {
      this.children.set(pid, child);
      child.once('close', () => this.children.delete(pid));
    }
    const abort = (): void => void killTree(child);
    spec.signal?.addEventListener('abort', abort, { once: true });
    child.once('close', () => spec.signal?.removeEventListener('abort', abort));
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(spec.stdin ?? '');
    return child;
  }
}
