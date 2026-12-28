import type { AgentMessage } from '../../domain/model/agent-message.ts';
import type { AgentSession } from '../../domain/model/agent-session.ts';
import type { DiffResult } from '../../domain/ports/worktree-manager.ts';

const MAX_ITEM = 3000;
const MAX_MESSAGES = 12;

/** Contexte lisible par n'importe quel moteur, utilisé quand la session native est perdue ou change de provider. */
export function buildPortableContext(
  agent: AgentSession,
  history: readonly AgentMessage[],
  diff: DiffResult | null,
  currentId: string,
): string {
  const lines = [
    '## Context recovered from a previous session',
    'You take over work started by another session. The files already contain its changes.',
    `Objective:\n${agent.objective.slice(0, MAX_ITEM)}`,
  ];
  const past = history.filter((message) => message.id !== currentId && message.type !== 'PROGRESS').slice(-MAX_MESSAGES);
  if (past.length > 0) {
    lines.push('Earlier exchanges:', ...past.map((message) => `- [${message.type}] ${message.content.slice(0, MAX_ITEM)}`));
  }
  if (diff && diff.files.length > 0) {
    lines.push(
      'Files changed so far:',
      ...diff.files.slice(0, 100).map((file) => `- ${file.path} (${file.status}, +${file.additions} -${file.deletions})`),
    );
  }
  if (agent.lastTest) lines.push(`Last test run: \`${agent.lastTest.command}\` ${agent.lastTest.passed ? 'passed' : 'failed'}`);
  return lines.join('\n');
}
