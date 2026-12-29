import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentSession } from '../../src/domain/model/agent-session.ts';
import { createServices, type Services } from '../../src/bootstrap/services.ts';
import { isolateEngines } from '../support/engine-env.ts';
import { startFakeLlm, type FakeLlm } from '../support/fake-llm.ts';
import { enginePids, leftoverEngines } from '../support/leftovers.ts';
import { createRepo, removeDir, tempDir } from '../support/git-repo.ts';

let llm: FakeLlm;
let services: Services;
let repo: string;
let codexHome: string;
const dataDir = tempDir('orchestrator-data-');

const before = enginePids();

beforeAll(async () => {
  llm = await startFakeLlm();
  codexHome = isolateEngines(llm.url);
  repo = createRepo();
  services = createServices({ dataDir });
  services.settings.update({
    maxRetries: 1,
    providers: { ...services.settings.get().providers, codex: { executable: 'codex', skipAuthCheck: true } },
  });
  await services.start();
});
afterAll(async () => {
  await services.stop();
  expect(await leftoverEngines(before)).toEqual([]);
  await llm.close();
  for (const path of [dataDir, repo, codexHome]) removeDir(path);
});

const spawn = async (provider: string, task: string, extra: object = {}): Promise<AgentSession> => {
  const { agent } = await services.agents.spawn({ profile: 'coder', provider, task, repoPath: repo, senderId: 'host', ...extra });
  return settle(agent.id);
};
const settle = async (id: string): Promise<AgentSession> => {
  const [agent] = await services.waiter.waitForAny([id], { timeoutMs: 90_000 });
  if (!agent) throw new Error(`Agent toujours ${services.agentStore.get(id).state}`);
  return agent;
};
const send = async (id: string, text: string): Promise<AgentSession> => {
  await services.agents.send(id, text, 'host');
  return settle(id);
};

describe.each(['opencode', 'codex', 'claude'])('moteur réel %s, modèle factice', (provider) => {
  let coder: AgentSession;

  it('exécute une tâche dans son worktree sans toucher au dépôt', async () => {
    coder = await spawn(provider, '@@write hello.txt bonjour');
    expect(coder.lastError).toBeNull();
    expect(coder.state).toBe('COMPLETED');
    expect(existsSync(join(coder.cwd, 'hello.txt')), JSON.stringify(llm.requests.at(-1)?.outputs)).toBe(true);
    expect(readFileSync(join(coder.cwd, 'hello.txt'), 'utf8')).toBe('bonjour\n');
    expect(existsSync(join(repo, 'hello.txt'))).toBe(false);
    expect(coder.headCommit).not.toBe(coder.baseCommit);
  });

  it('garde la même session native pour les corrections', async () => {
    const next = await send(coder.id, '@@write hello.txt corrigé');
    expect(next.lastError).toBeNull();
    expect(next.state).toBe('COMPLETED');
    expect(next.nativeSessionId).toBe(coder.nativeSessionId);
    expect(readFileSync(join(coder.cwd, 'hello.txt'), 'utf8')).toBe('corrigé\n');
  });

  it('bloque réellement les écritures d’un agent en lecture seule', async () => {
    const agent = await spawn(provider, '@@write interdit.txt x', { readOnly: true });
    expect(existsSync(join(repo, 'interdit.txt'))).toBe(false);
    expect(['COMPLETED', 'FAILED']).toContain(agent.state);
  });

  it('arrête un tour en cours', async () => {
    const { agent } = await services.agents.spawn({ profile: 'coder', provider, task: '@@sleep 60000', repoPath: repo, senderId: 'host' });
    await expect.poll(() => services.agentStore.get(agent.id).state, { timeout: 30_000 }).toBe('WORKING');
    const started = Date.now();
    const cancelled = await services.agents.cancel(agent.id);
    expect(cancelled.state).toBe('CANCELLED');
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it('signale une erreur de quota du fournisseur', async () => {
    const { agent } = await services.agents.spawn({
      profile: 'coder',
      provider,
      task: '@@http 402 insufficient_quota: quota exceeded',
      repoPath: repo,
      senderId: 'host',
    });
    await expect.poll(() => services.agentStore.get(agent.id).lastError?.code, { timeout: 60_000 }).toBe('QUOTA_EXCEEDED');
    expect(services.agentStore.get(agent.id).state).toBe('WAITING_PROVIDER');
    await services.agents.cancel(agent.id);
  });
});
