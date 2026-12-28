import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import type { ProviderReport } from '../../application/agents/provider-monitor.ts';
import { AppError } from '../../domain/model/app-error.ts';
import type { DaemonClient } from '../../infrastructure/ipc/daemon-client.ts';
import { NodeProcessManager } from '../../infrastructure/processes/process-manager.ts';

interface LiveOptions {
  yes: boolean;
  long: boolean;
  providers: string[];
}

interface Agent {
  agentId: string;
  state: string;
  commit: string;
  nativeSessionId: string | null;
  error: { code: string; message: string } | null;
  result: { summary: string; requiresChanges: boolean | null } | null;
}

/** Vrais agents, vrais modèles. Rien n'est simulé : un scénario impossible est annoncé « non exécuté ». */
export async function testLive(client: DaemonClient, options: LiveOptions): Promise<void> {
  const { providers } = (await client.call('providers.list', { refresh: true })) as { providers: ProviderReport[] };
  const usable = providers.filter(
    (item) =>
      item.enabled &&
      item.detection.installed &&
      item.auth.state === 'authenticated' &&
      (options.providers.length === 0 || options.providers.includes(item.id)),
  );
  for (const item of providers.filter((provider) => !usable.includes(provider)))
    console.log(`Non exécuté : ${item.name} (${item.detection.installed ? item.auth.detail : 'non installé'})`);
  if (usable.length === 0) throw new AppError('PROVIDER_UNAVAILABLE', 'Aucun moteur connecté : aucun test réel n’est possible');
  await confirm(usable, options);

  const repo = await createRepo();
  console.log(`Dépôt temporaire : ${repo}`);
  const results: [string, boolean, string][] = [];
  const check = (name: string, passed: boolean, detail: string): void => {
    results.push([name, passed, detail]);
    console.log(`${passed ? 'Réussi' : 'Échec '} : ${name}. ${detail}`);
  };
  const coders: { provider: ProviderReport; agent: Agent }[] = [];
  for (const provider of usable) {
    const first = await run(client, {
      profile: 'coder',
      provider: provider.id,
      repoPath: repo,
      task: 'Create sum.mjs exporting a function sum(a, b) that returns a + b.',
    });
    check(`${provider.name}, tâche`, first.state === 'COMPLETED', describe(first));
    if (first.state !== 'COMPLETED') continue;
    const rounds = options.long ? 10 : 1;
    let last = first;
    for (let round = 1; round <= rounds; round++)
      last = await reply(
        client,
        first.agentId,
        `Add an exported function f${round}() to sum.mjs that returns ${round}. Keep everything else.`,
      );
    const diff = (await client.call('agents.diff', { agentId: first.agentId })) as { patch: string };
    const kept = diff.patch.includes('sum') && diff.patch.includes(`f${rounds}`) && diff.patch.includes('f1');
    check(
      `${provider.name}, ${rounds} correction(s) dans la même session`,
      kept && last.nativeSessionId === first.nativeSessionId,
      `session ${last.nativeSessionId ?? 'inconnue'}`,
    );
    coders.push({ provider, agent: last });
  }
  const coder = coders[0];
  const reviewer = usable.find((item) => item.id !== coder?.provider.id);
  if (coder && reviewer) {
    const review = await run(client, {
      profile: 'reviewer',
      provider: reviewer.id,
      repoPath: repo,
      reviewOf: coder.agent.agentId,
      task: 'Check that sum.mjs is correct.',
    });
    check(
      `${reviewer.name} relit ${coder.provider.name}`,
      review.state === 'COMPLETED' && review.result?.requiresChanges !== null,
      describe(review),
    );
  } else console.log('Non exécuté : relecture par un second moteur (un seul moteur connecté)');
  if (results.some(([, passed]) => !passed)) process.exitCode = 1;
}

async function confirm(usable: readonly ProviderReport[], options: LiveOptions): Promise<void> {
  const turns = usable.length * (options.long ? 11 : 2) + 1;
  console.log(
    `Ce test lance environ ${turns} tours réels avec : ${usable.map((item) => item.name).join(', ')}.\nIl consomme ton quota ou tes crédits chez ces fournisseurs.`,
  );
  if (options.yes) return;
  if (!process.stdin.isTTY) throw new AppError('APPROVAL_REQUIRED', 'Ajoute --yes pour accepter cette consommation');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question('Continuer ? (o/N) ');
  prompt.close();
  if (!/^o(ui)?$/i.test(answer.trim())) throw new AppError('APPROVAL_REQUIRED', 'Test annulé');
}

async function run(client: DaemonClient, input: Record<string, unknown>): Promise<Agent> {
  const { agentId } = (await client.call('agents.spawn', input)) as Agent;
  return waitFor(client, agentId);
}

async function reply(client: DaemonClient, agentId: string, message: string): Promise<Agent> {
  await client.call('agents.send', { agentId, message });
  return waitFor(client, agentId);
}

async function waitFor(client: DaemonClient, agentId: string): Promise<Agent> {
  for (;;) {
    const { done } = (await client.call('agents.wait', { agentIds: [agentId], timeoutSeconds: 60 })) as { done: boolean };
    if (done) return (await client.call('agents.status', { agentId })) as Agent;
  }
}

async function createRepo(): Promise<string> {
  const repo = mkdtempSync(join(tmpdir(), 'orchestrator-live-'));
  const processes = new NodeProcessManager();
  writeFileSync(join(repo, 'README.md'), '# Test\n');
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@localhost'];
  for (const args of [
    ['init', '-b', 'main'],
    ['add', '-A'],
    [...identity, 'commit', '-m', 'init'],
  ])
    await processes.run({ file: 'git', args, cwd: repo });
  return repo;
}

function describe(agent: Agent): string {
  return agent.error ? `${agent.error.code} : ${agent.error.message}` : (agent.result?.summary.split('\n', 1)[0] ?? agent.state);
}
