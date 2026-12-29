import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { AppError } from '../../domain/model/app-error.ts';
import type { DiffResult, FileChange, IWorktreeManager, MergeResult, WorktreeInfo } from '../../domain/ports/worktree-manager.ts';
import { assertInside } from '../security/paths.ts';
import type { GitClient } from './git-client.ts';

const STATUS: Record<string, FileChange['status']> = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed' };

export class GitWorktreeManager implements IWorktreeManager {
  constructor(
    private readonly git: GitClient,
    private readonly root: () => string,
  ) {}

  async resolveRepo(path: string): Promise<string> {
    if (!existsSync(path)) throw new AppError('INVALID_INPUT', `Dossier introuvable : ${path}`);
    const result = await this.git.tryRun(path, ['rev-parse', '--show-toplevel']);
    if (result.exitCode !== 0)
      throw new AppError('GIT_ERROR', `${path} n'est pas un dépôt Git. Lance « git init » puis fais un premier commit.`);
    return realpathSync.native(result.stdout.trim());
  }

  async headCommit(path: string): Promise<string> {
    const result = await this.git.tryRun(path, ['rev-parse', '--verify', 'HEAD^{commit}']);
    if (result.exitCode !== 0)
      throw new AppError('GIT_ERROR', 'Le dépôt n’a aucun commit. Fais un premier commit avant de lancer un agent.');
    return result.stdout.trim();
  }

  async hasUncommittedChanges(path: string): Promise<boolean> {
    return (await this.git.run(path, ['status', '--porcelain'])).trim() !== '';
  }

  async create(repo: string, agentId: string, base: string): Promise<WorktreeInfo> {
    const path = this.pathFor(repo, agentId);
    const branch = `orchestrator/${agentId}`;
    await this.git.run(repo, ['worktree', 'add', '-b', branch, path, base]);
    return { path, branch, baseCommit: base };
  }

  async createDetached(repo: string, agentId: string, commit: string): Promise<WorktreeInfo> {
    const path = this.pathFor(repo, agentId);
    await this.git.run(repo, ['worktree', 'add', '--detach', path, commit]);
    return { path, branch: null, baseCommit: commit };
  }

  async checkpoint(worktree: string, message: string): Promise<string | null> {
    if (!(await this.hasUncommittedChanges(worktree))) return null;
    await this.git.run(worktree, ['add', '-A']);
    await this.git.run(worktree, ['commit', '--no-verify', '-m', message], { identity: true });
    return this.headCommit(worktree);
  }

  async diff(worktree: string, base: string, options: { file?: string; maxBytes: number }): Promise<DiffResult> {
    // Marque les fichiers non suivis sans enregistrer leur contenu, pour qu'ils apparaissent dans le diff.
    await this.git.run(worktree, ['add', '--intent-to-add', '--all']);
    if (options.file) assertInside(worktree, options.file);
    const scope = options.file ? ['--', `:(literal)${options.file}`] : [];
    const common = ['--no-ext-diff', '--no-textconv', '--find-renames', base];
    const [names, counts, patch] = await Promise.all([
      this.git.run(worktree, ['diff', '--name-status', '-z', ...common, ...scope]),
      this.git.run(worktree, ['diff', '--numstat', '-z', ...common, ...scope]),
      this.git.run(worktree, ['diff', ...common, ...scope]),
    ]);
    const truncated = Buffer.byteLength(patch) > options.maxBytes;
    return { files: parseChanges(names, counts), patch: truncated ? patch.slice(0, options.maxBytes) : patch, truncated };
  }

  async combine(repo: string, commits: readonly string[]): Promise<string> {
    const [first, ...others] = commits;
    if (!first) throw new AppError('INVALID_INPUT', 'Aucun commit à réunir');
    let current = first;
    for (const commit of others) {
      const result = await this.git.tryRun(repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', current, commit]);
      const [tree = '', ...conflicts] = result.stdout.split('\0').filter((part) => part !== '');
      if (result.exitCode !== 0)
        throw new AppError('CONFLICT', `Les tâches précédentes se contredisent : ${conflicts.join(', ') || result.stderr.trim()}`);
      const args = ['commit-tree', tree, '-p', current, '-p', commit, '-m', 'Réunit les tâches précédentes'];
      current = (await this.git.run(repo, args, { identity: true })).trim();
    }
    return current;
  }

  async conflicts(repo: string, commit: string): Promise<string[]> {
    const result = await this.git.tryRun(repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', 'HEAD', commit]);
    if (result.exitCode === 0) return [];
    if (result.exitCode !== 1) throw new AppError('GIT_ERROR', `Vérification des conflits impossible : ${result.stderr.trim()}`);
    return result.stdout
      .split('\0')
      .slice(1)
      .filter((name) => name !== '');
  }

  async integrate(repo: string, commit: string, message: string): Promise<MergeResult> {
    const conflicts = await this.conflicts(repo, commit);
    if (conflicts.length > 0) return { merged: false, conflicts, reason: 'Conflits avec la branche actuelle' };
    return this.merge(repo, commit, message);
  }

  async remove(repo: string, worktree: string, branch: string | null): Promise<void> {
    assertInside(this.root(), worktree);
    if (existsSync(worktree)) {
      if (await this.hasUncommittedChanges(worktree)) {
        throw new AppError('CONFLICT', `Le worktree contient des modifications non enregistrées : ${worktree}`);
      }
      // --force est nécessaire pour les fichiers ignorés (node_modules) ; le travail est déjà vérifié.
      await this.git.run(repo, ['worktree', 'remove', '--force', worktree]);
    } else {
      await this.git.run(repo, ['worktree', 'prune']);
    }
    // -d refuse de supprimer une branche non fusionnée : elle est alors conservée.
    if (branch) await this.git.tryRun(repo, ['branch', '-d', branch]);
  }

  async diskUsageMb(): Promise<number> {
    return existsSync(this.root()) ? (await directorySize(this.root())) / 1_048_576 : 0;
  }

  private async merge(cwd: string, commit: string, message: string): Promise<MergeResult> {
    const result = await this.git.tryRun(cwd, ['merge', '--no-ff', '--no-verify', '-m', message, commit], { identity: true });
    if (result.exitCode === 0) {
      const branch = (await this.git.run(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
      return { merged: true, commit: await this.headCommit(cwd), branch };
    }
    const unmerged = await this.git.tryRun(cwd, ['diff', '--name-only', '--diff-filter=U', '-z']);
    const inProgress = await this.git.tryRun(cwd, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
    if (inProgress.exitCode === 0) await this.git.run(cwd, ['merge', '--abort']);
    return {
      merged: false,
      conflicts: unmerged.stdout.split('\0').filter((name) => name !== ''),
      reason: (result.stderr || result.stdout).trim().slice(0, 1000),
    };
  }

  private pathFor(repo: string, agentId: string): string {
    const key = `${basename(repo).replace(/[^\w.-]/g, '_')}-${createHash('sha256').update(repo).digest('hex').slice(0, 8)}`;
    const folder = join(this.root(), key);
    mkdirSync(folder, { recursive: true });
    return join(realpathSync.native(folder), agentId);
  }
}

function parseChanges(names: string, counts: string): FileChange[] {
  const numbers = new Map<string, [number, number]>();
  const parts = counts.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(parts[i] ?? '');
    if (!match) continue;
    // Un renommage laisse le nom vide, suivi de l'ancien puis du nouveau chemin.
    const name = match[3] || (parts[(i += 2)] ?? '');
    numbers.set(name, [Number(match[1]) || 0, Number(match[2]) || 0]);
  }
  const files: FileChange[] = [];
  const tokens = names.split('\0').filter((token) => token !== '');
  for (let i = 0; i < tokens.length; i++) {
    const code = tokens[i]?.[0] ?? '';
    if (code === 'R' || code === 'C') i++;
    const path = tokens[++i] ?? '';
    const [additions, deletions] = numbers.get(path) ?? [0, 0];
    files.push({ path, status: STATUS[code] ?? 'other', additions, deletions });
  }
  return files;
}

async function directorySize(path: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(path, { withFileTypes: true }).catch(() => [])) {
    const full = join(path, entry.name);
    if (entry.isDirectory()) total += await directorySize(full);
    else total += (await lstat(full).catch(() => ({ size: 0 }))).size;
  }
  return total;
}
