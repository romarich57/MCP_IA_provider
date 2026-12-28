import type { IEventRepository } from '../../domain/ports/repositories.ts';
import type { IClock } from '../../domain/ports/services.ts';
import type { ChangeService } from '../changes/change-service.ts';
import type { AgentStore } from '../sessions/agent-store.ts';
import type { SettingsService } from '../settings/settings-service.ts';

const DAY_MS = 86_400_000;

/** Nettoyage selon la rétention. Seuls les worktrees propres sont supprimés ; leurs branches restent. */
export class Housekeeping {
  constructor(
    private readonly store: AgentStore,
    private readonly changes: ChangeService,
    private readonly events: IEventRepository,
    private readonly settings: SettingsService,
    private readonly clock: IClock,
  ) {}

  async sweep(): Promise<{ worktrees: number; events: number }> {
    const { worktreeRetentionDays, logRetentionDays } = this.settings.get();
    const now = this.clock.now();
    let worktrees = 0;
    for (const agent of this.store.list({ states: ['COMPLETED', 'FAILED', 'CANCELLED', 'BLOCKED', 'INTERRUPTED'] })) {
      const expired = agent.lastActivityAt < now - worktreeRetentionDays * DAY_MS;
      // Le worktree d'un relecteur ne contient aucun travail : il part dès le lendemain.
      const spent = agent.readOnly && agent.lastActivityAt < now - DAY_MS;
      if ((expired || spent) && (await this.changes.cleanup(agent))) worktrees++;
    }
    return { worktrees, events: this.events.prune(now - logRetentionDays * DAY_MS) };
  }
}
