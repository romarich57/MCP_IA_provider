import { errorMessage } from '../../domain/model/app-error.ts';
import { classifyProviderError } from '../../domain/model/provider-error.ts';
import type { AgentEvent } from '../../domain/ports/provider.ts';
import type { CommandSpec, IProcessManager } from '../../domain/ports/services.ts';

export type JsonRecord = Record<string, unknown>;

export function asRecord(value: unknown): JsonRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : null;
}

export function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** Traduit une ligne JSON du moteur. Les types inconnus renvoient une liste vide. */
export type LineTranslator = (line: JsonRecord) => AgentEvent[];

/**
 * Exécute un moteur en ligne de commande pour un tour et garantit un événement final,
 * même si le moteur s'arrête sans prévenir.
 */
export async function* runCliTurn(
  processes: IProcessManager,
  spec: CommandSpec,
  translate: LineTranslator,
): AsyncGenerator<AgentEvent> {
  let finished = false;
  try {
    const child = await processes.start(spec);
    yield { type: 'process', pid: child.pid };
    for await (const line of child.lines) {
      const record = parseLine(line);
      if (!record || finished) continue;
      for (const event of translate(record)) {
        yield event;
        if (event.type === 'completed' || event.type === 'failed') {
          finished = true;
          break;
        }
      }
    }
    const { code, stderr } = await child.exit;
    if (!finished) {
      const detail = stderr.trim().slice(-1500) || `Le moteur s'est arrêté sans résultat (code ${code ?? 'signal'})`;
      yield { type: 'failed', error: classifyProviderError(detail, 'PROCESS_CRASH') };
    }
  } catch (error) {
    if (!finished) yield { type: 'failed', error: classifyProviderError(errorMessage(error), 'PROCESS_CRASH') };
  }
}

function parseLine(line: string): JsonRecord | null {
  try {
    return asRecord(JSON.parse(line));
  } catch {
    return null;
  }
}

export function firstLine(text: string, max = 200): string {
  const line = text.trim().split('\n', 1)[0] ?? '';
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

/** Version d'un exécutable, ou null s'il est absent. */
export async function readVersion(processes: IProcessManager, executable: string): Promise<string | null> {
  try {
    const result = await processes.run({ file: executable, args: ['--version'], timeoutMs: 20_000 });
    return result.exitCode === 0 ? (/\d+\.\d+\.\d+[\w.-]*/.exec(result.stdout)?.[0] ?? result.stdout.trim()) : null;
  } catch {
    return null;
  }
}
