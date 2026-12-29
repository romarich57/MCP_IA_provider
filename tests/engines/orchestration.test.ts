import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServices, type Services } from '../../src/bootstrap/services.ts';
import { isolateEngines } from '../support/engine-env.ts';
import { startFakeLlm, type FakeLlm } from '../support/fake-llm.ts';
import { enginePids, leftoverEngines } from '../support/leftovers.ts';
import { createRepo, git, removeDir, tempDir } from '../support/git-repo.ts';

let llm: FakeLlm;
let services: Services;
let repo: string;
let codexHome: string;
const dataDir = tempDir('orchestrator-data-');
const TEST_COMMAND = 'node check.mjs';

async function open(): Promise<void> {
  services = createServices({ dataDir });
  await services.start();
}

const before = enginePids();

beforeAll(async () => {
  llm = await startFakeLlm();
  codexHome = isolateEngines(llm.url);
  repo = createRepo({
    'README.md': '# Test\n',
    'check.mjs': "import { existsSync } from 'node:fs';\nprocess.exit(existsSync('a.txt') || existsSync('b.txt') ? 0 : 1);\n",
  });
  await open();
  const { profiles, providers } = services.settings.get();
  services.settings.update({
    providers: { ...providers, codex: { executable: 'codex', skipAuthCheck: true } },
    profiles: {
      ...profiles,
      coder: { ...profiles.coder, primary: { provider: 'opencode' } },
      reviewer: { ...profiles.reviewer, primary: { provider: 'codex' } },
      planner: { ...profiles.planner, primary: { provider: 'claude' } },
    },
  });
  services.approvals.approve(repo, TEST_COMMAND);
});
afterAll(async () => {
  await services.stop();
  expect(await leftoverEngines(before)).toEqual([]);
  await llm.close();
  for (const path of [dataDir, repo, codexHome]) removeDir(path);
});

const settle = async (id: string) => {
  const [agent] = await services.waiter.waitForAny([id], { timeoutMs: 90_000 });
  if (!agent) throw new Error(`Agent toujours ${services.agentStore.get(id).state}`);
  return agent;
};
const workflowDone = (id: string) => expect.poll(() => services.workflowStore.get(id).state, { timeout: 150_000, interval: 200 });

describe('orchestration avec les vrais moteurs', () => {
  it('OpenCode pose une question et attend la réponse dans le même tour', async () => {
    const { agent } = await services.agents.spawn({
      profile: 'coder',
      provider: 'opencode',
      task: '@@ask Quelle couleur ?\n@@write couleur.txt bleu',
      repoPath: repo,
      senderId: 'host',
    });
    const waiting = await settle(agent.id);
    expect(waiting.state).toBe('WAITING_INPUT');
    expect(waiting.pendingQuestion).toMatchObject({ text: 'Quelle couleur ?', options: ['Oui', 'Non'] });
    await services.agents.send(agent.id, 'Bleu', 'host');
    const finished = await settle(agent.id);
    expect(finished).toMatchObject({ state: 'COMPLETED', turns: 1, nativeSessionId: waiting.nativeSessionId });
    expect(existsSync(join(finished.cwd, 'couleur.txt'))).toBe(true);
  });

  it('refuse les commandes shell non autorisées d’OpenCode et de Claude Code', async () => {
    for (const provider of ['opencode', 'claude']) {
      const { agent } = await services.agents.spawn({
        profile: 'coder',
        provider,
        task: '@@bash touch commande.txt',
        repoPath: repo,
        senderId: 'host',
      });
      const finished = await settle(agent.id);
      expect(existsSync(join(finished.cwd, 'commande.txt'))).toBe(false);
    }
  });

  it('développe avec OpenCode, relit avec Codex, corrige, puis attend l’accord de fusion', async () => {
    const run = await services.workflows.start({
      workflow: 'code-and-review',
      objective: '@@write a.txt BUG',
      tasks: [],
      repoPath: repo,
      testCommand: TEST_COMMAND,
      setupCommand: null,
    });
    await workflowDone(run.id).toBe('WAITING_APPROVAL');
    const [task] = services.workflowStore.get(run.id).tasks;
    expect(task).toMatchObject({ status: 'waiting_approval', tested: true, round: 2, issues: [] });
    const coder = services.agentStore.get(task?.coderId ?? '');
    expect(coder).toMatchObject({ provider: 'opencode', turns: 2 });
    expect(task?.reviewerIds.map((id) => services.agentStore.get(id).provider)).toEqual(['codex', 'codex']);
    expect(existsSync(join(repo, 'a.txt'))).toBe(false);
    await services.workflows.approveMerge(run.id, 'task', coder.headCommit ?? '', 'chat');
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('FIXED\n');
    expect(services.workflowStore.get(run.id).state).toBe('COMPLETED');
    expect(existsSync(coder.cwd)).toBe(false);
  });

  it('planifie avec Claude Code et part du travail d’une tâche précédente', async () => {
    const plan = [
      { id: 'un', title: 'Un', description: '@@write b.txt un' },
      { id: 'deux', title: 'Deux', description: '@@write c.txt deux', dependsOn: ['un'] },
    ];
    const run = await services.workflows.start({
      workflow: 'full-cycle',
      objective: `@@plan ${JSON.stringify(plan)}`,
      tasks: [],
      repoPath: repo,
      testCommand: TEST_COMMAND,
      setupCommand: null,
    });
    await workflowDone(run.id).toBe('WAITING_APPROVAL');
    const { tasks } = services.workflowStore.get(run.id);
    expect(tasks.map((task) => task.status)).toEqual(['waiting_approval', 'waiting_approval']);
    const second = services.agentStore.get(tasks[1]?.coderId ?? '');
    expect(readFileSync(join(second.cwd, 'b.txt'), 'utf8')).toBe('un\n');
  });

  it('reprend un workflow après un arrêt du daemon, sans créer de second agent', async () => {
    const run = await services.workflows.start({
      workflow: 'code-and-review',
      objective: '@@sleep 6000\n@@write a.txt reprise',
      tasks: [],
      repoPath: repo,
      testCommand: null,
      setupCommand: null,
    });
    await expect.poll(() => services.agentStore.list({ workflowId: run.id })[0]?.state, { timeout: 30_000 }).toBe('WORKING');
    const before = services.agentStore.list({ workflowId: run.id })[0];
    await services.stop();
    await open();
    const reason = (): string =>
      JSON.stringify({
        run: services.workflowStore.get(run.id),
        agents: services.agentStore.list({ workflowId: run.id }),
        messages: services.queue.list({ workflowId: run.id }),
      });
    await expect.poll(() => services.workflowStore.get(run.id).state, { timeout: 60_000, interval: 200 }).not.toBe('RUNNING');
    expect(services.workflowStore.get(run.id).state, reason()).toBe('WAITING_APPROVAL');
    const coders = services.agentStore.list({ workflowId: run.id }).filter((agent) => agent.kind === 'coder');
    expect(coders).toHaveLength(1);
    expect(coders[0]).toMatchObject({ id: before?.id, nativeSessionId: before?.nativeSessionId });
    expect(services.workflowStore.get(run.id).tasks[0]?.issues[0]).toContain('Non testé');
  });

  it('fait dialoguer deux moteurs pendant dix échanges, dans l’ordre et dans les mêmes sessions', async () => {
    const start = async (provider: string) =>
      settle(
        (await services.agents.spawn({ profile: 'coder', provider, task: '@@write journal.txt 0', repoPath: repo, senderId: 'host' })).agent
          .id,
      );
    const agents = [await start('codex'), await start('opencode')];
    let carried = '0';
    for (let exchange = 1; exchange <= 10; exchange++) {
      const target = agents[exchange % 2];
      if (!target) throw new Error('agent manquant');
      await services.agents.send(
        target.id,
        `@@write journal.txt ${exchange}\n@@end {"status":"done","summary":"${carried}>${exchange}"}`,
        'host',
      );
      const finished = await settle(target.id);
      expect(finished.outcome?.summary).toBe(`${carried}>${exchange}`);
      carried = String(exchange);
    }
    for (const agent of agents) {
      const latest = services.agentStore.get(agent.id);
      expect(latest).toMatchObject({ nativeSessionId: agent.nativeSessionId, turns: 6 });
      const received = services.queue.list({ recipientId: agent.id });
      expect(received).toHaveLength(6);
      expect(received.every((message) => message.status === 'DELIVERED' && message.attempts === 1)).toBe(true);
    }
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });
});
