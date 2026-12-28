export interface WorktreeInfo {
  path: string;
  branch: string | null;
  baseCommit: string;
}

export interface FileChange {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'other';
  additions: number;
  deletions: number;
}

export interface DiffResult {
  files: FileChange[];
  patch: string;
  truncated: boolean;
}

export type MergeResult =
  | { merged: true; commit: string; branch: string }
  | { merged: false; conflicts: string[]; reason: string };

export interface IWorktreeManager {
  /** Racine du dépôt, ou erreur GIT_ERROR si `path` n'en fait pas partie. */
  resolveRepo(path: string): Promise<string>;
  headCommit(path: string): Promise<string>;
  hasUncommittedChanges(path: string): Promise<boolean>;
  create(repo: string, agentId: string, base: string): Promise<WorktreeInfo>;
  createDetached(repo: string, agentId: string, commit: string): Promise<WorktreeInfo>;
  /** Enregistre tout le travail, fichiers non suivis compris. null si rien n'a changé. */
  checkpoint(worktree: string, message: string): Promise<string | null>;
  diff(worktree: string, base: string, options: { file?: string; maxBytes: number }): Promise<DiffResult>;
  /** Commit qui réunit plusieurs versions, sans toucher à aucun dossier de travail. */
  combine(repo: string, commits: readonly string[]): Promise<string>;
  conflicts(repo: string, commit: string): Promise<string[]>;
  integrate(repo: string, commit: string, message: string): Promise<MergeResult>;
  /** Refuse de supprimer un worktree qui contient du travail non enregistré. */
  remove(repo: string, worktree: string, branch: string | null): Promise<void>;
  diskUsageMb(): Promise<number>;
}
