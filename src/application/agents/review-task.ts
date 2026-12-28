import type { AgentSession } from '../../domain/model/agent-session.ts';
import { AppError } from '../../domain/model/app-error.ts';
import type { IWorktreeManager } from '../../domain/ports/worktree-manager.ts';

const MAX_DIFF_BYTES = 100_000;

/** Consigne de relecture liée à un commit précis. Le diff est joint, car un relecteur n'a pas accès à Git. */
export async function buildReviewTask(task: string, reviewed: AgentSession, worktrees: IWorktreeManager): Promise<string> {
  if (!reviewed.branch || !reviewed.baseCommit || !reviewed.headCommit)
    throw new AppError('INVALID_STATE', "Cet agent n'a pas produit de modifications à relire");
  if (reviewed.worktreeRemoved) throw new AppError('INVALID_STATE', 'Les modifications de cet agent sont déjà fusionnées');
  const diff = await worktrees.diff(reviewed.cwd, reviewed.baseCommit, { maxBytes: MAX_DIFF_BYTES });
  if (diff.files.length === 0) throw new AppError('INVALID_STATE', "Cet agent n'a rien modifié : il n'y a rien à relire");
  // Une clôture plus longue que toutes celles du diff : son contenu ne peut pas la refermer.
  const longest = Math.max(2, ...[...diff.patch.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = '`'.repeat(longest + 1);
  return [
    task,
    `Original objective of the change:\n${reviewed.objective}`,
    `Reviewed commit: ${reviewed.headCommit} (base ${reviewed.baseCommit}). The current directory contains exactly that commit.`,
    `Changed files:\n${diff.files.map((file) => `- ${file.path} (${file.status}, +${file.additions} -${file.deletions})`).join('\n')}`,
    `${fence}diff\n${diff.patch}\n${fence}`,
    ...(diff.truncated ? ['The diff is truncated: read the changed files directly.'] : []),
  ].join('\n\n');
}
