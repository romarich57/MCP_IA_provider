import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { DaemonClient } from '../../infrastructure/ipc/daemon-client.ts';
import { AGENT_MARKER } from '../../infrastructure/processes/process-manager.ts';
import { ancestorsOf } from '../../infrastructure/processes/process-tree.ts';
import { createInertServer, createMcpServer } from './server.ts';

/** Certains moteurs filtrent l'environnement : la parenté des processus est donc vérifiée aussi. */
async function isNested(client: DaemonClient): Promise<boolean> {
  if (process.env[AGENT_MARKER]) return true;
  if (!(await client.isReady())) return false;
  const ancestors = await ancestorsOf(process.pid);
  if (ancestors.length === 0) return false;
  const result = (await client.call('system.nested', { ancestors })) as { nested: boolean };
  return result.nested;
}

/** Client léger : il peut être fermé à tout moment, le daemon garde les agents et l'état. */
export async function runStdioServer(dataDir: string): Promise<void> {
  const client = new DaemonClient(dataDir);
  const server = (await isNested(client))
    ? createInertServer()
    : createMcpServer({ call: (method, params, signal) => client.call(method, params, signal), defaultRepo: process.cwd() });
  await server.connect(new StdioServerTransport());
}
