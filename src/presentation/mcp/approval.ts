import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { AppError } from '../../domain/model/app-error.ts';

export type Approval = 'approved' | 'refused' | 'unsupported';

/** Pose la question directement à la personne, si le harnais prend en charge l'élicitation MCP. */
export async function askUser(server: McpServer, message: string, label: string, signal: AbortSignal): Promise<Approval> {
  if (!server.server.getClientCapabilities()?.elicitation) return 'unsupported';
  try {
    const answer = await server.server.elicitInput(
      {
        message,
        requestedSchema: {
          type: 'object',
          properties: { approve: { type: 'boolean', title: label, default: false } },
          required: ['approve'],
        },
      },
      { signal, timeout: 300_000 },
    );
    return answer.action === 'accept' && answer.content?.approve === true ? 'approved' : 'refused';
  } catch {
    signal.throwIfAborted();
    // Le client annonce l'élicitation mais ne sait pas l'afficher ici.
    return 'unsupported';
  }
}

export interface CommandRequest {
  command: string;
  repoPath: string;
}

export function commandRequest(error: unknown): CommandRequest | null {
  if (!(error instanceof AppError) || error.code !== 'APPROVAL_REQUIRED' || error.details?.kind !== 'command') return null;
  const { command, repoPath } = error.details;
  return typeof command === 'string' && typeof repoPath === 'string' ? { command, repoPath } : null;
}
