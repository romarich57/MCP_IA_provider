import { sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../presentation/cli/main.js', import.meta.url));

/**
 * Commande que le harnais doit lancer. Une copie du cache npx peut disparaître : on repasse alors par npx.
 * Pour une installation normale, le chemin exact marche même si le paquet n'est pas publié.
 */
export const LAUNCH_COMMAND: readonly string[] = CLI.includes(`${sep}_npx${sep}`)
  ? ['npx', '-y', 'mcp-agent-orchestrator', 'mcp']
  : [process.execPath, CLI, 'mcp'];
