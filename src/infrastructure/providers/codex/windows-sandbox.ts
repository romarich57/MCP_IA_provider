import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Vrai si la configuration choisit déjà un bac à sable Windows. */
export function choosesWindowsSandbox(config: string): boolean {
  let section = '';
  for (const line of config.split(/\r?\n/)) {
    const header = /^\s*\[+\s*([^\]]+?)\s*\]+/.exec(line);
    if (header) section = header[1] ?? '';
    else if (section === 'windows' && /^\s*sandbox\s*=/.test(line)) return true;
    else if (section === '' && /^\s*windows\s*(\.\s*sandbox\s*)?=/.test(line)) return true;
  }
  return false;
}

/**
 * Sous Windows, sans ce réglage, Codex passe en lecture seule sans le dire : l'agent finit sans rien écrire.
 * Ce mode active une protection et ne demande pas de droits administrateur. Un choix de l'utilisateur est gardé.
 */
export function windowsSandboxArgs(platform = process.platform, env = process.env): string[] {
  if (platform !== 'win32') return [];
  try {
    if (choosesWindowsSandbox(readFileSync(join(env.CODEX_HOME ?? join(homedir(), '.codex'), 'config.toml'), 'utf8'))) return [];
  } catch {
    // Pas de fichier de configuration : aucun choix à respecter.
  }
  return ['--config', 'windows.sandbox="unelevated"'];
}
