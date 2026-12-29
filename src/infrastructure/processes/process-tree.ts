import type { ChildProcess } from 'node:child_process';
import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const GRACE_MS = 4000;
const WINDOWS = process.platform === 'win32';

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Déjà terminé.
    }
  }
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Arrêt progressif : SIGTERM au groupe, puis SIGKILL s'il reste quelque chose. */
export async function killTree(child: Pick<ChildProcess, 'pid'>): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) return;
  if (WINDOWS) {
    await exec('taskkill', ['/PID', String(pid), '/T', '/F']).catch(() => undefined);
    return;
  }
  signalGroup(pid, 'SIGTERM');
  const deadline = Date.now() + GRACE_MS;
  while (Date.now() < deadline) {
    if (!groupAlive(pid)) return;
    await delay(50);
  }
  signalGroup(pid, 'SIGKILL');
}

async function windowsCommandLine(pid: number): Promise<string | null> {
  const script = `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`;
  const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
  return stdout.trim() || null;
}

export async function commandLineOf(pid: number): Promise<string | null> {
  try {
    if (WINDOWS) return await windowsCommandLine(pid);
    const { stdout } = await exec('ps', ['-o', 'args=', '-p', String(pid)]);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Ancêtres d'un processus, du plus proche au plus lointain. Vide sous Windows : PowerShell est trop lent pour
 * le démarrage d'un serveur MCP, et chaque moteur coupe déjà l'orchestrateur dans les sessions d'agent.
 */
export async function ancestorsOf(pid: number, maxDepth = 12): Promise<number[]> {
  const ancestors: number[] = [];
  if (WINDOWS) return ancestors;
  let current = pid;
  try {
    for (let depth = 0; depth < maxDepth; depth++) {
      const { stdout } = await exec('ps', ['-o', 'ppid=', '-p', String(current)]);
      const parent = Number(stdout.trim());
      if (!Number.isInteger(parent) || parent <= 1) break;
      ancestors.push(parent);
      current = parent;
    }
  } catch {
    // Processus disparu ou outil absent : la liste partielle reste utilisable.
  }
  return ancestors;
}
