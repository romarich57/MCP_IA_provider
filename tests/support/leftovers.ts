import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const ENGINES = /opencode|codex|claude/i;
/** Codex met à jour son catalogue de plugins par un `git fetch` détaché, qui se termine seul. */
const OTHER_TOOLS = /powershell|vitest|^\d+ "?(?:[^"]*[\\/])?git(?:\.exe)?"? /i;

function list(): string[] {
  const output =
    process.platform === 'win32'
      ? execFileSync(
          'powershell.exe',
          ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }'],
          { encoding: 'utf8', maxBuffer: 1e7 },
        )
      : execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8', maxBuffer: 1e7 });
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/** Moteurs déjà présents avant le test : ils ne nous appartiennent pas. */
export function enginePids(): Set<string> {
  return new Set(
    list()
      .filter((line) => ENGINES.test(line))
      .map((line) => line.split(' ', 1)[0] ?? ''),
  );
}

/** Moteurs encore vivants après l'arrêt de l'orchestrateur. Doit être vide. */
export async function leftoverEngines(before: Set<string>): Promise<string[]> {
  let left: string[] = [];
  for (let attempt = 0; attempt < 10; attempt++) {
    left = list().filter((line) => ENGINES.test(line) && !OTHER_TOOLS.test(line) && !before.has(line.split(' ', 1)[0] ?? ''));
    if (left.length === 0) break;
    await delay(500);
  }
  return left;
}
