import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FAKE_CODEX, startDaemon, type TestDaemon } from '../support/daemon.ts';
import { createRepo, removeDir } from '../support/git-repo.ts';

let daemon: TestDaemon;
let repo: string;
beforeEach(async () => {
  daemon = await startDaemon({ quotaRetryMinutes: 60 });
  repo = createRepo();
});
afterEach(async () => {
  await daemon.close();
  removeDir(repo);
});

const spawn = (task: string, extra: object = {}) => daemon.call('agents.spawn', { repoPath: repo, task, ...extra });
const wait = async (agentId: string) => (await daemon.call('agents.wait', { agentIds: [agentId], timeoutSeconds: 30 })).agents[0];
const kill = async (): Promise<void> => {
  const pid = daemon.client.info()?.pid ?? 0;
  process.kill(pid, 'SIGKILL');
  await expect.poll(() => daemon.client.info()).toBeNull();
};

describe('résilience', () => {
  it('un seul daemon par dossier de données', () => {
    const entry = fileURLToPath(new URL('../../dist/daemon/main.js', import.meta.url));
    const second = spawnSync(process.execPath, [entry], {
      env: { ...process.env, MCP_ORCHESTRATOR_HOME: daemon.dataDir },
      encoding: 'utf8',
    });
    expect(second.status).toBe(3);
  });

  it('après un arrêt brutal : agent marqué interrompu, moteur orphelin arrêté, reprise dans la même session', async () => {
    const { agentId } = await spawn('@@sleep 4000\n@@write apres.txt trop-tard');
    await expect.poll(async () => (await daemon.call('agents.status', { agentId })).state).toBe('WORKING');
    const { nativeSessionId, cwd } = await daemon.call('agents.status', { agentId });
    await kill();
    const status = await daemon.call('agents.status', { agentId });
    expect(status.state).toBe('INTERRUPTED');
    // Sur Windows, la ligne de commande d'un script passe par node.exe : la vérification reste la même.
    await new Promise((resolve) => setTimeout(resolve, 4500));
    expect(existsSync(join(cwd, 'apres.txt'))).toBe(false);
    await daemon.call('agents.resume', { agentId });
    expect(await wait(agentId)).toMatchObject({ state: 'COMPLETED', agentId });
    expect((await daemon.call('agents.status', { agentId })).nativeSessionId).toBe(nativeSessionId);
    const { messages } = await daemon.call('messages.list', { agentId });
    expect(messages.filter((message: any) => message.type === 'TASK')).toHaveLength(1);
  });

  it('un workflow reprend seul après un arrêt brutal, sans doublon', async () => {
    const run = await daemon.call('workflows.start', {
      workflow: 'code-and-review',
      objective: '@@sleep 1500\n@@write w.txt x',
      repoPath: repo,
    });
    await expect.poll(async () => (await daemon.call('agents.list', { workflowId: run.workflowId })).agents[0]?.state).toBe('WORKING');
    await kill();
    await expect
      .poll(async () => (await daemon.call('workflows.status', { workflowId: run.workflowId, waitSeconds: 5 })).state, { timeout: 40_000 })
      .not.toBe('RUNNING');
    const { agents } = await daemon.call('agents.list', { workflowId: run.workflowId });
    expect(agents.filter((agent: any) => agent.profile === 'coder')).toHaveLength(1);
  });

  it('réessaie, puis abandonne et garde le message', async () => {
    await daemon.call('settings.update', { patch: { maxRetries: 2 } });
    const { agentId } = await spawn('@@crash');
    expect(await wait(agentId)).toMatchObject({ state: 'FAILED', error: { code: 'PROCESS_CRASH' } });
    const { messages } = await daemon.call('messages.list', { agentId });
    expect(messages.find((message: any) => message.type === 'TASK')).toMatchObject({ status: 'DEAD_LETTER', attempts: 2 });
  });

  it('quota : attend sans secours, passe au moteur de secours sinon', async () => {
    const waiting = await spawn('@@fail insufficient_quota');
    await expect.poll(async () => (await daemon.call('agents.status', { agentId: waiting.agentId })).state).toBe('WAITING_PROVIDER');
    const settings = await daemon.call('settings.get');
    const coder = {
      ...settings.profiles.coder,
      primary: { provider: 'codex', model: null },
      fallback: [{ provider: 'claude', model: 'opus' }],
    };
    await daemon.call('settings.update', { patch: { profiles: { ...settings.profiles, coder } } });
    const switched = await spawn('@@fail insufficient_quota');
    await expect.poll(async () => (await daemon.call('agents.status', { agentId: switched.agentId })).provider).toBe('claude');
    await daemon.call('agents.cancel', { agentId: switched.agentId });
  });

  it('respecte la limite d’agents en parallèle et l’ordre des messages', async () => {
    await daemon.call('settings.update', { patch: { maxConcurrentAgents: 1 } });
    const first = await spawn('@@sleep 800');
    const second = await spawn('@@write b.txt b');
    expect((await daemon.call('agents.status', { agentId: second.agentId })).state).toBe('QUEUED');
    for (const text of ['un', 'deux', 'trois'])
      await daemon.call('agents.send', { agentId: first.agentId, message: `@@end {"status":"done","summary":"${text}"}` });
    expect((await wait(second.agentId)).state).toBe('COMPLETED');
    expect((await wait(first.agentId)).turns).toBe(4);
    const { messages } = await daemon.call('messages.list', { agentId: first.agentId });
    expect(messages.filter((message: any) => message.type === 'RESULT').map((message: any) => message.content)).toEqual([
      'Terminé',
      'un',
      'deux',
      'trois',
    ]);
  });

  it('une clé d’idempotence ne lance qu’un seul agent', async () => {
    const one = await spawn('@@write i.txt i', { idempotencyKey: 'k1' });
    const two = await spawn('@@write i.txt i', { idempotencyKey: 'k1' });
    expect(two.agentId).toBe(one.agentId);
  });

  it('pause après le tour, puis reprise', async () => {
    const { agentId } = await spawn('@@sleep 600');
    await expect.poll(async () => (await daemon.call('agents.status', { agentId })).state).toBe('WORKING');
    await daemon.call('agents.pause', { agentId });
    await daemon.call('agents.send', { agentId, message: '@@write p.txt p' });
    expect((await wait(agentId)).state).toBe('PAUSED');
    await daemon.call('agents.resume', { agentId });
    expect(await wait(agentId)).toMatchObject({ state: 'COMPLETED', turns: 2 });
  });

  it('interrompt un tour pour donner une nouvelle consigne', async () => {
    const { agentId } = await spawn('@@sleep 60000');
    await expect.poll(async () => (await daemon.call('agents.status', { agentId })).state).toBe('WORKING');
    await daemon.call('agents.send', { agentId, message: '@@write r.txt r', interrupt: true });
    expect(await wait(agentId)).toMatchObject({ state: 'COMPLETED', hasChanges: true });
  });

  it('bloque après la limite de relectures et garde le travail', async () => {
    await daemon.call('settings.update', { patch: { maxReviewRounds: 1 } });
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(join(repo, '.orchestrator', 'workflows'), { recursive: true });
    writeFileSync(
      join(repo, '.orchestrator', 'workflows', 'court.yaml'),
      readFileSync(new URL('../../workflows/code-and-review.yaml', import.meta.url), 'utf8')
        .replace('code-and-review', 'court')
        .replace('maxReviewRounds: 2', 'maxReviewRounds: 1'),
    );
    const tasks = [
      { id: 'mauvaise', title: 'Mauvaise', description: '@@write m.txt BUG' },
      { id: 'suite', title: 'Suite', description: 'x', dependsOn: ['mauvaise'] },
      { id: 'libre', title: 'Libre', description: '@@write l.txt ok' },
    ];
    const run = await daemon.call('workflows.start', { workflow: 'court', objective: 'x', tasks, repoPath: repo });
    const done = await daemon.call('workflows.status', { workflowId: run.workflowId, waitSeconds: 40 });
    expect(done.tasks.map((task: any) => task.status)).toEqual(['blocked', 'skipped', 'waiting_approval']);
    expect(done.tasks[0].issues.join()).toContain('Contient BUG');
    expect((await daemon.call('agents.diff', { agentId: done.tasks[0].coderId })).patch).toContain('BUG');
  });

  it('protège les fichiers du daemon', () => {
    expect(FAKE_CODEX).toBeTruthy();
    if (process.platform === 'win32') return;
    for (const name of readdirSync(daemon.dataDir).filter((file) => /^(daemon|orchestrator)\./.test(file) && !/-(wal|shm)$/.test(file))) {
      expect(statSync(join(daemon.dataDir, name)).mode & 0o077, name).toBe(0);
    }
    expect(statSync(daemon.dataDir).mode & 0o077).toBe(0);
  });
});
