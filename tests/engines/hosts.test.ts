import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NodeProcessManager } from '../../src/infrastructure/processes/process-manager.ts';
import { CLI, startDaemon, type TestDaemon } from '../support/daemon.ts';
import { isolateEngines } from '../support/engine-env.ts';
import { startFakeLlm, type FakeLlm } from '../support/fake-llm.ts';
import { createRepo, removeDir } from '../support/git-repo.ts';

let llm: FakeLlm;
let daemon: TestDaemon;
let repo: string;
let codexHome: string;
const SERVER = { command: process.execPath, args: [CLI, 'mcp'] };

beforeAll(async () => {
  llm = await startFakeLlm();
  codexHome = isolateEngines(llm.url);
  daemon = await startDaemon({ providers: { codex: { executable: 'codex', skipAuthCheck: true } } });
  process.env.MCP_ORCHESTRATOR_HOME = daemon.dataDir;
  repo = createRepo();
});
afterAll(async () => {
  await daemon.close();
  await llm.close();
  for (const path of [repo, codexHome]) removeDir(path);
});

const run = (file: string, args: string[], stdin = '') =>
  new NodeProcessManager().run({
    file,
    args,
    cwd: repo,
    stdin,
    timeoutMs: 120_000,
    // Ce processus est un pilote, pas un agent : il ne porte pas la marque des sous-agents.
    env: { MCP_ORCHESTRATOR_AGENT: undefined, MCP_ORCHESTRATOR_HOME: daemon.dataDir },
  });
const prompt = (provider: string, task: string): string =>
  `@@mcp spawn_agent ${JSON.stringify({ provider, task, idempotencyKey: undefined })}`;
const spawned = async (task: string) => {
  const { agents } = await daemon.call('agents.list', {});
  const agent = agents.find((item: any) => item.objective === task);
  if (!agent) return null;
  return (await daemon.call('agents.wait', { agentIds: [agent.agentId], timeoutSeconds: 60 })).agents[0];
};

describe('vrais harnais comme pilotes, modèle factice', () => {
  it('Claude Code lance un agent Codex', async () => {
    const config = join(repo, '..', `mcp-${process.pid}.json`);
    writeFileSync(config, JSON.stringify({ mcpServers: { orchestrator: SERVER } }));
    const result = await run(
      'claude',
      [
        '-p',
        '--output-format',
        'stream-json',
        '--verbose',
        '--mcp-config',
        config,
        '--strict-mcp-config',
        '--allowedTools',
        'mcp__orchestrator',
      ],
      prompt('codex', '@@write par-claude.txt x'),
    );
    expect(await spawned('@@write par-claude.txt x'), result.stdout.slice(-3000)).toMatchObject({
      state: 'COMPLETED',
      provider: 'codex',
      hasChanges: true,
    });
  });

  it('Codex lance un agent Claude Code', async () => {
    const added = await run('codex', [
      'mcp',
      'add',
      'orchestrator',
      '--env',
      `MCP_ORCHESTRATOR_HOME=${daemon.dataDir}`,
      '--',
      SERVER.command,
      ...SERVER.args,
    ]);
    expect(added.exitCode, added.stderr).toBe(0);
    // L'accord par appel est une décision de l'utilisateur dans Codex ; elle est donnée ici dans sa configuration.
    const path = join(codexHome, 'config.toml');
    writeFileSync(
      path,
      readFileSync(path, 'utf8').replace(
        '[mcp_servers.orchestrator]',
        '[mcp_servers.orchestrator]\ndefault_tools_approval_mode = "approve"',
      ),
    );
    const result = await run('codex', ['exec', '--json', '-'], prompt('claude', '@@write par-codex.txt x'));
    expect(
      await spawned('@@write par-codex.txt x'),
      `${llm.requests.at(-1)?.tools.join()}\n${result.stdout}\n${result.stderr}`.slice(-3000),
    ).toMatchObject({
      state: 'COMPLETED',
      provider: 'claude',
      hasChanges: true,
    });
  });

  it('un agent Codex ne voit pas l’orchestrateur, même déclaré dans sa configuration', async () => {
    llm.requests.length = 0;
    const { agentId } = await daemon.call('agents.spawn', { repoPath: repo, provider: 'codex', task: '@@write interne.txt x' });
    await daemon.call('agents.wait', { agentIds: [agentId], timeoutSeconds: 60 });
    expect(llm.requests.length).toBeGreaterThan(0);
    expect(JSON.stringify(llm.requests.map((request) => request.tools))).not.toContain('orchestrator');
  });

  it('OpenCode lance un agent Codex', async () => {
    const folder = join(process.env.XDG_CONFIG_HOME ?? '', 'opencode');
    mkdirSync(folder, { recursive: true });
    const added = await run('opencode', [
      'mcp',
      'add',
      'orchestrator',
      '--env',
      `MCP_ORCHESTRATOR_HOME=${daemon.dataDir}`,
      '--',
      SERVER.command,
      ...SERVER.args,
    ]);
    expect(added.exitCode, added.stdout + added.stderr).toBe(0);
    const result = await run('opencode', ['run', '--format', 'json'], prompt('codex', '@@write par-opencode.txt x'));
    expect(await spawned('@@write par-opencode.txt x'), `${result.stdout}\n${result.stderr}`.slice(-3000)).toMatchObject({
      state: 'COMPLETED',
      provider: 'codex',
    });
  });

  it('un agent OpenCode ne peut pas rappeler l’orchestrateur', async () => {
    llm.requests.length = 0;
    await daemon.call('settings.update', { patch: { providers: { codex: { executable: 'codex', skipAuthCheck: true } } } });
    const before = (await daemon.call('agents.list', {})).agents.length;
    const { agentId } = await daemon.call('agents.spawn', { repoPath: repo, provider: 'opencode', task: prompt('codex', 'recursif') });
    await daemon.call('agents.wait', { agentIds: [agentId], timeoutSeconds: 90 });
    expect((await daemon.call('agents.list', {})).agents.length).toBe(before + 1);
    const own = llm.requests
      .flatMap((request) => request.tools)
      .filter((name) => /orchestrator.*(spawn_agent|run_workflow|send_message|merge_agent)/.test(name));
    expect(llm.requests.length).toBeGreaterThan(0);
    expect(own).toEqual([]);
  });
});
