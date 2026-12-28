import { classifyProviderError } from '../../../domain/model/provider-error.ts';
import type { AgentEvent } from '../../../domain/ports/provider.ts';
import { asRecord, asString, firstLine, type JsonRecord } from '../cli-turn.ts';

/** Traduit le flux JSONL de `codex exec --json`. */
export function createCodexTranslator(): (line: JsonRecord) => AgentEvent[] {
  let lastText = '';
  let lastError = '';
  return (line) => {
    switch (line.type) {
      case 'thread.started': {
        const id = asString(line.thread_id);
        return id ? [{ type: 'session', nativeSessionId: id }] : [];
      }
      case 'item.started':
      case 'item.completed': {
        const item = asRecord(line.item);
        if (!item) return [];
        if (item.type === 'agent_message' && line.type === 'item.completed') {
          lastText = asString(item.text) ?? '';
          return [{ type: 'progress', text: firstLine(lastText) }];
        }
        const text = describeItem(item, line.type === 'item.started');
        return text ? [{ type: 'progress', text }] : [];
      }
      case 'error':
        // Codex réessaie souvent après une erreur : seul `turn.failed` est définitif.
        lastError = asString(line.message) ?? '';
        return [{ type: 'progress', text: `Erreur signalée : ${firstLine(lastError)}` }];
      case 'turn.failed':
        return [{ type: 'failed', error: classifyProviderError(asString(asRecord(line.error)?.message) ?? lastError) }];
      case 'turn.completed':
        return [{ type: 'completed', text: lastText }];
      default:
        return [];
    }
  };
}

function describeItem(item: JsonRecord, started: boolean): string | null {
  if (item.type === 'command_execution' && started) return `Commande : ${firstLine(asString(item.command) ?? '')}`;
  if (item.type === 'file_change' && !started) {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    const paths = changes.map((change) => asString(asRecord(change)?.path)).filter((path) => path !== null);
    return `Fichiers modifiés : ${paths.slice(0, 5).join(', ')}`;
  }
  if (item.type === 'web_search' && started) return 'Recherche web';
  return null;
}
