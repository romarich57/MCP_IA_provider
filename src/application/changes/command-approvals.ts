import { createHash } from 'node:crypto';
import type { IKeyValueStore } from '../../domain/ports/repositories.ts';
import type { IClock } from '../../domain/ports/services.ts';

const KEY = 'approved-commands';

export interface ApprovedCommand {
  repoPath: string;
  command: string;
  approvedAt: number;
}

/** Commandes que l'utilisateur accepte d'exécuter dans un dépôt donné. Changer la commande redemande l'accord. */
export class CommandApprovals {
  constructor(
    private readonly store: IKeyValueStore,
    private readonly clock: IClock,
  ) {}

  list(): ApprovedCommand[] {
    return Object.values(this.read());
  }

  isApproved(repoPath: string, command: string): boolean {
    return keyOf(repoPath, command) in this.read();
  }

  approve(repoPath: string, command: string): void {
    this.store.set(KEY, { ...this.read(), [keyOf(repoPath, command)]: { repoPath, command, approvedAt: this.clock.now() } });
  }

  revoke(repoPath: string, command: string): void {
    const { [keyOf(repoPath, command)]: _removed, ...rest } = this.read();
    this.store.set(KEY, rest);
  }

  private read(): Record<string, ApprovedCommand> {
    return (this.store.get(KEY) ?? {}) as Record<string, ApprovedCommand>;
  }
}

function keyOf(repoPath: string, command: string): string {
  return createHash('sha256').update(`${repoPath}\0${command}`).digest('hex');
}
