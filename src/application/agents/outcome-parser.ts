import { z } from 'zod';
import type { TurnOutcome } from '../../domain/model/turn-outcome.ts';

const issue = z.object({
  severity: z.enum(['critical', 'major', 'minor']).catch('major'),
  description: z.string().max(4000),
  file: z.string().max(1000).nullish(),
  line: z.number().int().nullish().catch(null),
});
const task = z.object({
  id: z.string().regex(/^[\w-]{1,40}$/),
  title: z.string().min(1).max(200),
  description: z.string().max(8000).default(''),
  dependsOn: z.array(z.string()).max(50).default([]),
});
const block = z.object({
  status: z.enum(['done', 'question', 'blocked']),
  summary: z.string().max(20_000).default(''),
  question: z.string().max(8000).nullish(),
  requiresChanges: z.boolean().nullish(),
  issues: z.array(issue).max(200).default([]),
  tasks: z.array(task).max(50).default([]),
});

const MAX_SUMMARY = 20_000;

/** Lit le bloc de fin de tour. Sans bloc valide, le texte brut est gardé et `structured` vaut false. */
export function parseOutcome(text: string, messageId: string, finishedAt: number): TurnOutcome {
  const base = { messageId, finishedAt, commit: null };
  for (const candidate of candidates(text)) {
    const parsed = block.safeParse(candidate);
    if (!parsed.success) continue;
    const { data } = parsed;
    return {
      ...base,
      status: data.status,
      summary: data.summary || withoutBlock(text),
      question: data.question ?? null,
      requiresChanges: data.requiresChanges ?? null,
      issues: data.issues.map((item) => ({ ...item, file: item.file ?? null, line: item.line ?? null })),
      tasks: data.tasks,
      structured: true,
    };
  }
  return {
    ...base,
    status: 'done',
    summary: text.trim().slice(0, MAX_SUMMARY),
    question: null,
    requiresChanges: null,
    issues: [],
    tasks: [],
    structured: false,
  };
}

function* candidates(text: string): Generator {
  const fences = [...text.matchAll(/```(?:orchestrator|json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```/g)].reverse();
  for (const fence of fences) yield tryParse(fence[1] ?? '');
  const start = text.lastIndexOf('\n{');
  yield tryParse(text.slice(start + 1).trim());
}

function tryParse(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function withoutBlock(text: string): string {
  return text
    .replace(/```orchestrator[\s\S]*?```/g, '')
    .trim()
    .slice(0, MAX_SUMMARY);
}
