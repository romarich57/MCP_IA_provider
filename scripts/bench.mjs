import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DaemonClient } from '../dist/infrastructure/ipc/daemon-client.js';
import { createServices } from '../dist/bootstrap/services.js';

/** Mesures réelles, sans moteur : démarrage, mémoire et processeur au repos, latence interne, poids de l'interface. */
const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'orchestrator-bench-')));
process.env.MCP_ORCHESTRATOR_PORT = '0';
const client = new DaemonClient(dataDir);
const started = performance.now();
const { pid } = await client.ensureStarted();
const startMs = Math.round(performance.now() - started);

await delay(5000);
const health = await client.call('system.health', {});
const cpu = () => {
  if (process.platform !== 'linux') return null;
  const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
  return Number(fields[11]) + Number(fields[12]);
};
const before = cpu();
await delay(10_000);
const cpuPercent = before === null ? 'non mesuré' : `${((cpu() - before) / 10).toFixed(1)} %`;

const calls = [];
for (let i = 0; i < 200; i++) {
  const at = performance.now();
  await client.call('settings.get', {});
  calls.push(performance.now() - at);
}
await client.stop();

const services = createServices({ dataDir });
const latencies = [];
let at = 0;
services.bus.subscribe(() => latencies.push(performance.now() - at));
for (let i = 0; i < 1000; i++) {
  at = performance.now();
  services.bus.publish({ type: 'agent.progress', agentId: 'agent-bench', text: 'x' });
}
await services.stop();

const assets = 'dist/presentation/dashboard';
const bytes = readdirSync(assets).reduce((total, name) => total + statSync(join(assets, name)).size, 0);
const p95 = (values) => `${values.toSorted((a, b) => a - b)[Math.floor(values.length * 0.95)].toFixed(2)} ms`;
console.table({
  'Démarrage du daemon': { mesure: `${startMs} ms`, objectif: '< 3000 ms' },
  'Mémoire au repos': { mesure: `${health.memoryMb} Mo`, objectif: '< 150 Mo' },
  'Processeur au repos': { mesure: cpuPercent, objectif: 'faible' },
  'Événement interne, enregistrement compris (p95)': { mesure: p95(latencies), objectif: '< 100 ms' },
  'Appel IPC (p95)': { mesure: p95(calls), objectif: '-' },
  'Ressources du tableau de bord': { mesure: `${Math.round(bytes / 1024)} Ko`, objectif: '< 500 Ko' },
});
rmSync(dataDir, { recursive: true, force: true });
