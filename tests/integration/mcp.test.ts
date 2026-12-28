import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLI, startDaemon, type TestDaemon } from '../support/daemon.ts';
import { createRepo, removeDir } from '../support/git-repo.ts';

let daemon: TestDaemon;
let repo: string;
beforeAll(async () => {
  daemon = await startDaemon();
  repo = createRepo({ 'README.md': '# Test\n', 'check.mjs': 'process.exit(0);\n' });
});
afterAll(async () => {
  await daemon.close();
  removeDir(repo);
});

/** Harnais de test. `answer` : réponse de la personne aux demandes d'accord ; null si le harnais ne sait pas les poser. */
async function connect(answer: boolean | null, env: Record<string, string> = {}) {
  const questions: string[] = [];
  const client = new Client({ name: 'test', version: '1' }, { capabilities: answer === null ? {} : { elicitation: {} } });
  if (answer !== null) {
    client.setRequestHandler(ElicitRequestSchema, (request) => {
      questions.push(request.params.message);
      return { action: 'accept', content: { approve: answer } };
    });
  }
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [CLI, 'mcp'],
      cwd: repo,
      env: { ...(process.env as Record<string, string>), MCP_ORCHESTRATOR_HOME: daemon.dataDir, ...env },
      stderr: 'pipe',
    }),
  );
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<any> => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]?.text ?? '{}';
    return { isError: result.isError === true, ...JSON.parse(text) };
  };
  const wait = async (agentId: string): Promise<any> => {
    for (;;) {
      const result = await call('wait_for_agent', { agentIds: [agentId], timeoutSeconds: 20 });
      if (result.done || result.isError) return result.agents[0];
    }
  };
  return { client, call, wait, questions };
}

describe('serveur MCP stdio et daemon réels', () => {
  it('expose les outils avec un schéma d’entrée et de sortie', async () => {
    const { client } = await connect(null);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      'cancel_agent',
      'cancel_workflow',
      'get_diff',
      'get_messages',
      'get_status',
      'get_workflow_status',
      'list_agents',
      'list_sessions',
      'merge_agent',
      'pause_workflow',
      'resume_workflow',
      'run_tests',
      'run_workflow',
      'send_message',
      'spawn_agent',
      'wait_for_agent',
    ]);
    expect(tools.every((tool) => tool.outputSchema && (tool.description?.length ?? 0) > 20)).toBe(true);
    await client.close();
  });

  it('déroule tout le mode libre : code, relecture, correction, fusion', async () => {
    const { client, call, wait, questions } = await connect(true);
    expect((await call('list_agents')).providers.find((item: any) => item.id === 'codex')).toMatchObject({ usable: true });
    const coder = await call('spawn_agent', { profile: 'Développeur', task: '@@write a.txt BUG' });
    expect(coder).toMatchObject({ isError: false, provider: 'codex' });
    expect((await wait(coder.agentId)).state).toBe('COMPLETED');
    const reviewer = await call('spawn_agent', { profile: 'reviewer', reviewOf: coder.agentId, task: 'Relis ce changement.' });
    expect((await wait(reviewer.agentId)).result).toMatchObject({ requiresChanges: true, issues: [{ file: 'a.txt' }] });
    await call('send_message', { agentId: coder.agentId, message: '@@write a.txt propre' });
    expect(await wait(coder.agentId)).toMatchObject({ state: 'COMPLETED', turns: 2 });
    const diff = await call('get_diff', { agentId: coder.agentId });
    expect(diff.files).toEqual([{ path: 'a.txt', status: 'added', additions: 1, deletions: 0 }]);
    expect(await call('merge_agent', { agentId: coder.agentId, expectedCommit: diff.commit })).toMatchObject({
      merged: true,
      branch: 'main',
    });
    expect(questions[0]).toContain('Version non testée');
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('propre\n');
    await client.close();
  });

  it('refuse une fusion sans accord, ou sur une version périmée', async () => {
    const silent = await connect(null);
    const coder = await silent.call('spawn_agent', { task: '@@write refus.txt x' });
    const { commit } = await silent.wait(coder.agentId);
    expect((await silent.call('merge_agent', { agentId: coder.agentId, expectedCommit: commit })).error.code).toBe('APPROVAL_REQUIRED');
    expect(
      (await silent.call('merge_agent', { agentId: coder.agentId, expectedCommit: 'a'.repeat(40), userApproved: true })).error.code,
    ).toBe('CONFLICT');
    const refusing = await connect(false);
    // Même si le modèle affirme avoir l'accord, la réponse de la personne l'emporte.
    expect((await refusing.call('merge_agent', { agentId: coder.agentId, expectedCommit: commit, userApproved: true })).error.code).toBe(
      'APPROVAL_REQUIRED',
    );
    expect(existsSync(join(repo, 'refus.txt'))).toBe(false);
    await Promise.all([silent.client.close(), refusing.client.close()]);
  });

  it('demande l’accord pour une commande de test, puis finit le workflow après la fermeture du harnais', async () => {
    const silent = await connect(null);
    const refused = await silent.call('run_workflow', {
      workflow: 'code-and-review',
      objective: '@@write w.txt x',
      testCommand: 'node check.mjs',
    });
    expect(refused.error.message).toContain('approve "node check.mjs"');
    await silent.client.close();
    const { client, call, questions } = await connect(true);
    const run = await call('run_workflow', {
      workflow: 'code-and-review',
      objective: '@@sleep 1500\n@@write w.txt x',
      testCommand: 'node check.mjs',
    });
    expect(questions).toHaveLength(1);
    expect(run.state).toBe('RUNNING');
    await client.close();
    const status = await daemon.call('workflows.status', { workflowId: run.workflowId, waitSeconds: 40 });
    expect(status).toMatchObject({ state: 'WAITING_APPROVAL', tasks: [{ tested: true, status: 'waiting_approval' }] });
  });

  it('attend de façon bornée et rend une question à l’hôte', async () => {
    const { client, call, wait } = await connect(null);
    const slow = await call('spawn_agent', { task: '@@sleep 3000' });
    const started = Date.now();
    expect(await call('wait_for_agent', { agentIds: [slow.agentId], timeoutSeconds: 1 })).toMatchObject({ done: false });
    expect(Date.now() - started).toBeLessThan(2500);
    const asking = await call('spawn_agent', { task: '@@end {"status":"question","summary":"","question":"Quel port ?"}' });
    expect(await wait(asking.agentId)).toMatchObject({ state: 'WAITING_INPUT', question: { text: 'Quel port ?' } });
    const { messages } = await call('get_messages', { limit: 100 });
    expect(messages.some((message: any) => message.type === 'QUESTION' && message.content === 'Quel port ?')).toBe(true);
    await call('send_message', { agentId: asking.agentId, message: '8080' });
    expect((await wait(asking.agentId)).state).toBe('COMPLETED');
    await client.close();
  });

  it('ne donne aucun outil à un sous-agent', async () => {
    const { client } = await connect(null, { MCP_ORCHESTRATOR_AGENT: '1' });
    await expect(client.listTools()).rejects.toThrow();
    await client.close();
  });
});

describe('MCP par HTTP local, en option', () => {
  it('est désactivé par défaut, puis répond avec le jeton du daemon', async () => {
    const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
    const info = daemon.client.info();
    const open = async (): Promise<Client> => {
      const client = new Client({ name: 'test', version: '1' });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${info?.port}/mcp`), {
          requestInit: { headers: { authorization: `Bearer ${info?.token}` } },
        }),
      );
      return client;
    };
    await expect(open()).rejects.toThrow();
    await daemon.call('settings.update', { patch: { mcpHttp: true } });
    const client = await open();
    expect((await client.listTools()).tools).toHaveLength(16);
    const result = await client.callTool({ name: 'spawn_agent', arguments: { task: '@@write http.txt x', repoPath: repo } });
    expect(result.structuredContent).toMatchObject({ provider: 'codex' });
    await client.close();
  });
});
