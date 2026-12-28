import type { AgentSession } from '../../domain/model/agent-session.ts';
import { AppError, errorMessage } from '../../domain/model/app-error.ts';
import type { ILogger } from '../../domain/ports/services.ts';
import type { DiffResult, IWorktreeManager, MergeResult } from '../../domain/ports/worktree-manager.ts';
import type { AgentRunner } from '../sessions/agent-runner.ts';
import type { AgentStore } from '../sessions/agent-store.ts';
import type { SettingsService } from '../settings/settings-service.ts';

/** Origine de l'accord de fusion. `policy` est réservé au moteur de workflow quand l'utilisateur l'a permis. */
export type MergeApprovalSource = 'chat' | 'dashboard' | 'policy';

export interface MergeInput {
  agentId: string;
  /** Commit vu par la personne qui approuve : protège contre un changement de dernière minute. */
  expectedCommit: string;
  source: MergeApprovalSource;
}

export class ChangeService {
  constructor(
    private readonly store: AgentStore,
    private readonly runner: AgentRunner,
    private readonly worktrees: IWorktreeManager,
    private readonly settings: SettingsService,
    private readonly logger: ILogger,
  ) {}

  async diff(
    agentId: string,
    options: { file?: string; maxBytes: number },
  ): Promise<DiffResult & { commit: string | null; conflicts: string[] }> {
    const agent = this.withWorktree(agentId);
    const diff = await this.worktrees.diff(agent.cwd, agent.baseCommit ?? 'HEAD', options);
    const conflicts = agent.headCommit ? await this.worktrees.conflicts(agent.repoPath, agent.headCommit) : [];
    return { ...diff, commit: agent.headCommit, conflicts };
  }

  /** L'accord doit venir du bon endroit et porter sur le commit actuel. */
  async merge(input: MergeInput): Promise<MergeResult> {
    const agent = this.withWorktree(input.agentId);
    const { mergeApproval, allowAutoMerge, removeWorktreeAfterMerge } = this.settings.get();
    if (this.runner.isActive(agent.id)) throw new AppError('INVALID_STATE', "L'agent travaille encore. Attends la fin de son tour.");
    if (input.source === 'policy' && !allowAutoMerge)
      throw new AppError('APPROVAL_REQUIRED', 'La fusion automatique est désactivée dans les réglages', { kind: 'merge' });
    if (mergeApproval === 'dashboard' && input.source === 'chat') {
      throw new AppError('APPROVAL_REQUIRED', 'Les réglages imposent de valider les fusions dans le tableau de bord', { kind: 'merge' });
    }
    if (agent.headCommit === agent.baseCommit) throw new AppError('INVALID_STATE', "Cet agent n'a rien modifié");
    if (agent.headCommit !== input.expectedCommit) {
      throw new AppError('CONFLICT', 'Les modifications ont changé depuis ta dernière lecture. Relis le diff puis recommence.', {
        currentCommit: agent.headCommit,
      });
    }
    if (await this.worktrees.hasUncommittedChanges(agent.cwd))
      throw new AppError('CONFLICT', 'Le worktree contient des modifications non enregistrées');
    const result = await this.worktrees.integrate(
      agent.repoPath,
      input.expectedCommit,
      `Intègre ${agent.name} (${agent.id})\n\n${agent.objective.slice(0, 500)}`,
    );
    if (!result.merged) return result;
    this.store.patch(agent.id, { mergedCommit: result.commit });
    this.logger.info('Fusion effectuée', { agentId: agent.id, commit: result.commit, source: input.source });
    if (removeWorktreeAfterMerge) await this.cleanup(this.store.get(agent.id));
    return result;
  }

  /** Supprime les worktrees d'un agent terminé. Une branche non fusionnée est conservée par Git. */
  async cleanup(agent: AgentSession): Promise<boolean> {
    if (agent.worktreeRemoved || agent.cwd === agent.repoPath || this.runner.isActive(agent.id)) return false;
    try {
      await this.worktrees.remove(agent.repoPath, agent.cwd, agent.branch);
      this.store.patch(agent.id, { worktreeRemoved: true });
      return true;
    } catch (error) {
      this.logger.warn('Worktree conservé', { agentId: agent.id, error: errorMessage(error) });
      return false;
    }
  }

  private withWorktree(agentId: string): AgentSession {
    const agent = this.store.get(agentId);
    if (!agent.branch) throw new AppError('INVALID_STATE', "Cet agent est en lecture seule : il n'a pas de modifications");
    if (agent.worktreeRemoved)
      throw new AppError(
        'INVALID_STATE',
        agent.mergedCommit ? `Déjà fusionné (${agent.mergedCommit})` : 'Le worktree de cet agent a été nettoyé',
      );
    return agent;
  }
}
