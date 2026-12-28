import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { AppError, errorMessage } from '../../domain/model/app-error.ts';

export function success(value: unknown): CallToolResult {
  const structured = value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : { value };
  return { content: [{ type: 'text', text: JSON.stringify(structured) }], structuredContent: structured };
}

/** Une erreur attendue est renvoyée au modèle, qui peut alors corriger son appel. */
export function failure(error: unknown): CallToolResult {
  const code = error instanceof AppError ? error.code : 'DAEMON_ERROR';
  const details = error instanceof AppError ? error.details : undefined;
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ error: { code, message: errorMessage(error), ...(details ? { details } : {}) } }) }],
  };
}
