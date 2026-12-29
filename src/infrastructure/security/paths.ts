import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { AppError } from '../../domain/model/app-error.ts';

/** Vérifie que `target` reste dans `root`, liens symboliques résolus. */
export function assertInside(root: string, target: string): string {
  const base = realpathSync.native(root);
  const candidate = resolve(base, target);
  let real = candidate;
  try {
    real = realpathSync.native(candidate);
  } catch {
    // Le fichier peut avoir été supprimé : le chemin calculé suffit alors.
  }
  for (const path of [candidate, real]) {
    const rel = relative(base, path);
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new AppError('PERMISSION_DENIED', `Chemin hors de l'espace de travail : ${target}`);
    }
  }
  return candidate;
}
