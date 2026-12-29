import { chmodSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const NAME = 'mcp-agent-orchestrator';

export function resolveDataDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.MCP_ORCHESTRATOR_HOME) return resolve(env.MCP_ORCHESTRATOR_HOME);
  if (process.platform === 'win32') return join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), NAME);
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', NAME);
  return join(env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), NAME);
}

/** Crée le dossier, accessible au seul utilisateur sous macOS et Linux. Renvoie sa forme longue (Windows a aussi des noms courts). */
export function ensureDataDir(path: string): string {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') chmodSync(path, 0o700);
  return realpathSync.native(path);
}
