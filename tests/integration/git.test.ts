import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitClient } from '../../src/infrastructure/git/git-client.ts';
import { GitWorktreeManager } from '../../src/infrastructure/git/worktree-manager.ts';
import { NodeProcessManager } from '../../src/infrastructure/processes/process-manager.ts';
import { createRepo, git, removeDir, tempDir } from '../support/git-repo.ts';

let repo: string;
let root: string;
let manager: GitWorktreeManager;
beforeEach(() => {
  repo = createRepo({ 'a.txt': 'un\ndeux\n', 'b.txt': 'b\n' });
  root = tempDir('orchestrator-trees-');
  manager = new GitWorktreeManager(new GitClient(new NodeProcessManager()), () => root);
});
afterEach(() => {
  removeDir(repo);
  removeDir(root);
});

const open = async (id = 'agent-1') => manager.create(repo, id, await manager.headCommit(repo));

describe('worktrees', () => {
  it('montre les fichiers modifiés, ajoutés, renommés et supprimés', async () => {
    const tree = await open();
    writeFileSync(join(tree.path, 'a.txt'), 'un\ntrois\n');
    writeFileSync(join(tree.path, 'été.txt'), 'x\n');
    renameSync(join(tree.path, 'b.txt'), join(tree.path, 'c.txt'));
    const diff = await manager.diff(tree.path, tree.baseCommit, { maxBytes: 100_000 });
    expect(diff.files.map((file) => [file.path, file.status]).sort()).toEqual([
      ['a.txt', 'modified'],
      ['c.txt', 'renamed'],
      ['été.txt', 'added'],
    ]);
    expect(diff.files.find((file) => file.path === 'a.txt')).toMatchObject({ additions: 1, deletions: 1 });
    expect((await manager.diff(tree.path, tree.baseCommit, { file: 'été.txt', maxBytes: 100_000 })).files).toHaveLength(1);
  });

  it('refuse un chemin hors du worktree, liens symboliques compris', async () => {
    const tree = await open();
    for (const file of ['../../secret', '/etc/passwd'])
      await expect(manager.diff(tree.path, tree.baseCommit, { file, maxBytes: 10 })).rejects.toThrow(/hors/);
    if (process.platform !== 'win32') {
      symlinkSync('/etc', join(tree.path, 'lien'));
      await expect(manager.diff(tree.path, tree.baseCommit, { file: 'lien/passwd', maxBytes: 10 })).rejects.toThrow(/hors/);
    }
  });

  it('fusionne une version, puis nettoie', async () => {
    const tree = await open();
    writeFileSync(join(tree.path, 'n.txt'), 'n\n');
    const commit = (await manager.checkpoint(tree.path, 'travail')) ?? '';
    expect(await manager.checkpoint(tree.path, 'rien')).toBeNull();
    expect(await manager.integrate(repo, commit, 'fusion')).toMatchObject({ merged: true, branch: 'main' });
    expect(existsSync(join(repo, 'n.txt'))).toBe(true);
    await manager.remove(repo, tree.path, tree.branch);
    expect(existsSync(tree.path)).toBe(false);
    expect(git(repo, 'branch', '--list', 'orchestrator/*')).toBe('');
  });

  it('détecte un conflit sans modifier le dépôt', async () => {
    const tree = await open();
    writeFileSync(join(tree.path, 'a.txt'), 'agent\n');
    const commit = (await manager.checkpoint(tree.path, 'agent')) ?? '';
    writeFileSync(join(repo, 'a.txt'), 'moi\n');
    git(repo, 'commit', '-qam', 'moi');
    expect(await manager.integrate(repo, commit, 'fusion')).toMatchObject({ merged: false, conflicts: ['a.txt'] });
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('moi\n');
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  it('n’écrase pas une modification non enregistrée de l’utilisateur', async () => {
    const tree = await open();
    writeFileSync(join(tree.path, 'a.txt'), 'agent\n');
    const commit = (await manager.checkpoint(tree.path, 'agent')) ?? '';
    writeFileSync(join(repo, 'a.txt'), 'en cours\n');
    expect((await manager.integrate(repo, commit, 'fusion')).merged).toBe(false);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('en cours\n');
  });

  it('garde un worktree qui contient du travail, et la branche non fusionnée', async () => {
    const tree = await open();
    writeFileSync(join(tree.path, 'n.txt'), 'n\n');
    await expect(manager.remove(repo, tree.path, tree.branch)).rejects.toThrow(/non enregistrées/);
    await manager.checkpoint(tree.path, 'travail');
    await manager.remove(repo, tree.path, tree.branch);
    expect(git(repo, 'branch', '--list', 'orchestrator/*')).toContain('orchestrator/agent-1');
  });

  it('refuse de supprimer un dossier hors de son espace', async () => {
    await expect(manager.remove(repo, repo, null)).rejects.toThrow(/hors/);
  });

  it('réunit deux tâches, ou signale leur contradiction', async () => {
    const commits: string[] = [];
    for (const [id, file, text] of [
      ['agent-1', 'x.txt', 'x'],
      ['agent-2', 'y.txt', 'y'],
      ['agent-3', 'x.txt', 'autre'],
    ] as const) {
      const tree = await open(id);
      writeFileSync(join(tree.path, file), `${text}\n`);
      commits.push((await manager.checkpoint(tree.path, id)) ?? '');
    }
    const [one = '', two = '', three = ''] = commits;
    const combined = await manager.combine(repo, [one, two]);
    expect(git(repo, 'ls-tree', '--name-only', combined).split('\n')).toEqual(['a.txt', 'b.txt', 'x.txt', 'y.txt']);
    await expect(manager.combine(repo, [one, three])).rejects.toThrow(/x\.txt/);
  });

  it('n’exécute pas un hook écrit par un agent', async () => {
    const tree = await open();
    const hooks = join(tree.path, 'hooks');
    mkdirSync(hooks);
    writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\ntouch "$PWD/hook-lance"\n', { mode: 0o755 });
    git(repo, 'config', 'core.hooksPath', hooks);
    await manager.checkpoint(tree.path, 'travail');
    expect(existsSync(join(tree.path, 'hook-lance'))).toBe(false);
  });
});
