import { classifyProviderError, isWaitable } from '../../../domain/model/provider-error.ts';
import type { AgentEvent } from '../../../domain/ports/provider.ts';
import { asRecord, asString, firstLine, type JsonRecord } from '../cli-turn.ts';

/** Traduit le flux `claude -p --output-format stream-json`. */
export function createClaudeTranslator(): (line: JsonRecord) => AgentEvent[] {
  let resetAt: number | undefined;
  return (line) => {
    if (line.type === 'rate_limit_event') {
      const info = asRecord(line.rate_limit_info);
      // Accepte secondes et millisecondes. Les autres statuts sont de simples avertissements.
      if (info?.status === 'rejected' && typeof info.resetsAt === 'number')
        resetAt = info.resetsAt < 1e12 ? info.resetsAt * 1000 : info.resetsAt;
      return [];
    }
    if (line.type === 'system') return translateSystem(line);
    if (line.type === 'assistant') return translateAssistant(line);
    if (line.type !== 'result') return [];
    const text = asString(line.result) ?? '';
    // Une erreur d'API garde `subtype: "success"` : seul is_error fait foi.
    if (line.is_error === true || line.subtype !== 'success') {
      const errors = Array.isArray(line.errors) ? line.errors.join(' ') : '';
      const status = typeof line.api_error_status === 'number' ? `${line.api_error_status} ` : '';
      const error = classifyProviderError(`${status}${text || errors || String(line.subtype)}`);
      return [{ type: 'failed', error: isWaitable(error.code) && resetAt !== undefined ? { ...error, resetAt } : error }];
    }
    return [{ type: 'completed', text }];
  };
}

function translateSystem(line: JsonRecord): AgentEvent[] {
  if (line.subtype === 'init') {
    const id = asString(line.session_id);
    return id ? [{ type: 'session', nativeSessionId: id }] : [];
  }
  if (line.subtype === 'api_retry') return [{ type: 'progress', text: `Nouvel essai du moteur : ${asString(line.error) ?? 'erreur'}` }];
  if (line.subtype === 'permission_denied') return [{ type: 'progress', text: `Action refusée : ${asString(line.tool_name) ?? 'outil'}` }];
  return [];
}

function translateAssistant(line: JsonRecord): AgentEvent[] {
  if (line.parent_tool_use_id) return [];
  const content = asRecord(line.message)?.content;
  if (!Array.isArray(content)) return [];
  return content.flatMap((raw): AgentEvent[] => {
    const block = asRecord(raw);
    if (block?.type === 'text') return [{ type: 'progress', text: firstLine(asString(block.text) ?? '') }];
    if (block?.type !== 'tool_use') return [];
    const input = asRecord(block.input) ?? {};
    const target = asString(input.file_path) ?? asString(input.command) ?? asString(input.pattern) ?? '';
    return [{ type: 'progress', text: `${asString(block.name) ?? 'Outil'} ${firstLine(target)}`.trim() }];
  });
}
