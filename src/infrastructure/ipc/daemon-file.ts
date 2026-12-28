import { closeSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { isAlive } from '../processes/process-tree.ts';

const schema = z.object({
  pid: z.number().int().positive(),
  port: z.number().int().positive(),
  token: z.string().min(32),
  version: z.string(),
});
export type DaemonInfo = z.infer<typeof schema>;

const infoPath = (dataDir: string): string => join(dataDir, 'daemon.json');
const lockPath = (dataDir: string): string => join(dataDir, 'daemon.lock');

/** Adresse et jeton du daemon, lisibles par le seul utilisateur. */
export function readDaemonInfo(dataDir: string): DaemonInfo | null {
  try {
    const info = schema.parse(JSON.parse(readFileSync(infoPath(dataDir), 'utf8')));
    return isAlive(info.pid) ? info : null;
  } catch {
    return null;
  }
}

export function writeDaemonInfo(dataDir: string, info: DaemonInfo): void {
  const temporary = `${infoPath(dataDir)}.tmp`;
  writeFileSync(temporary, JSON.stringify(info), { mode: 0o600 });
  renameSync(temporary, infoPath(dataDir));
}

/** Un seul daemon par dossier de données. Renvoie false si un autre est déjà actif. */
export function acquireLock(dataDir: string): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const file = openSync(lockPath(dataDir), 'wx', 0o600);
      writeSync(file, String(process.pid));
      closeSync(file);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const owner = Number(readFileSync(lockPath(dataDir), 'utf8'));
      if (Number.isInteger(owner) && owner > 0 && owner !== process.pid && isAlive(owner)) return false;
      rmSync(lockPath(dataDir), { force: true });
    }
  }
  return false;
}

export function releaseLock(dataDir: string): void {
  rmSync(infoPath(dataDir), { force: true });
  rmSync(lockPath(dataDir), { force: true });
}
