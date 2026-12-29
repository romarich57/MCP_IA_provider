import { request } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDaemon, type TestDaemon } from '../support/daemon.ts';
import { createRepo, removeDir } from '../support/git-repo.ts';

let daemon: TestDaemon;
let port: number;
let token: string;
let cookie: string;
let csrf: string;

interface Reply {
  status: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

/** fetch interdit de modifier Host : node:http permet de le falsifier comme le ferait une attaque. */
function send(path: string, headers: Record<string, string> = {}, method = 'GET', body = ''): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const outgoing = request(
      { host: '127.0.0.1', port, path, method, agent: false, headers: { host: `127.0.0.1:${port}`, ...headers } },
      (response) => {
        let text = '';
        response.setEncoding('utf8').on('data', (chunk: string) => (text += chunk));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: text, headers: response.headers }));
      },
    );
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}
const origin = (): string => `http://127.0.0.1:${port}`;

beforeAll(async () => {
  daemon = await startDaemon();
  const info = daemon.client.info();
  port = info?.port ?? 0;
  token = info?.token ?? '';
  const { url } = await daemon.call('dashboard');
  const path = url.slice(origin().length);
  const login = await send(path);
  cookie = String(login.headers['set-cookie']).split(';')[0] ?? '';
  expect(String(login.headers['set-cookie'])).toMatch(/HttpOnly.*SameSite=Strict/);
  expect((await send(path)).status).toBe(403);
  csrf = JSON.parse((await send('/api/session', { cookie })).body).csrf;
});
afterAll(() => daemon.close());

describe('accès HTTP local', () => {
  it('refuse un Host étranger (DNS rebinding) et un Origin étranger', async () => {
    expect((await send('/', { host: 'evil.example' })).status).toBe(403);
    expect((await send('/', { host: `evil.example:${port}` })).status).toBe(403);
    expect(
      (await send('/ipc/system.health', { authorization: `Bearer ${token}`, origin: 'https://evil.example' }, 'POST', '{}')).status,
    ).toBe(403);
  });
  it('exige le jeton pour l’IPC et une session pour l’API', async () => {
    expect((await send('/ipc/system.health', {}, 'POST', '{}')).status).toBe(401);
    expect((await send('/ipc/shutdown', { authorization: 'Bearer faux' }, 'POST', '{}')).status).toBe(401);
    expect((await send('/mcp', {}, 'POST', '{}')).status).toBe(401);
    expect((await send('/api/settings.get', { origin: origin() }, 'POST', '{}')).status).toBe(401);
    expect((await send('/api/events')).status).toBe(401);
  });
  it('exige Origin et jeton CSRF pour toute action', async () => {
    expect((await send('/api/settings.get', { cookie, 'x-csrf-token': csrf }, 'POST', '{}')).status).toBe(403);
    expect((await send('/api/settings.get', { cookie, origin: origin() }, 'POST', '{}')).status).toBe(403);
    expect((await send('/api/settings.get', { cookie, origin: origin(), 'x-csrf-token': csrf }, 'POST', '{}')).status).toBe(200);
  });
  it('pose une CSP stricte et ne sert que ses fichiers', async () => {
    const page = await send('/');
    expect(page.headers['content-security-policy']).toContain("default-src 'none'");
    expect(page.body).not.toMatch(/<script>|onclick|style=/);
    for (const path of ['/assets/../../cli/main.js', '/assets/..%2f..%2fcli%2fmain.js', '/assets/package.json', '/assets/%2e%2e'])
      expect([400, 404]).toContain((await send(path)).status);
  });
  it('n’affiche aucun jeton et refuse une requête énorme', async () => {
    const headers = { cookie, origin: origin(), 'x-csrf-token': csrf };
    for (const method of ['system.health', 'settings.get', 'providers.list'])
      expect((await send(`/api/${method}`, headers, 'POST', '{}')).body).not.toContain(token);
    // La taille annoncée suffit au refus. Envoyer le corps ferait échouer l'écriture quand le serveur ferme.
    expect((await send('/api/agents.spawn', { ...headers, 'content-length': String(2 * 1024 * 1024) }, 'POST')).status).toBe(413);
  });
});

describe('garde-fous de l’application', () => {
  it('refuse les entrées dangereuses', async () => {
    for (const agentId of ["agent-1' OR 1=1 --", '../../etc/passwd', ''])
      await expect(daemon.call('agents.status', { agentId })).rejects.toThrow(/invalide/);
    await expect(daemon.call('agents.test', { agentId: 'agent-0000000000', command: 'x' })).rejects.toThrow(/introuvable/);
    await expect(daemon.call('settings.update', { patch: { providers: { opencode: { url: 'http://evil.example' } } } })).rejects.toThrow(
      /locale/,
    );
  });

  it('impose la fusion par le tableau de bord quand le réglage le demande', async () => {
    const repo = createRepo();
    await daemon.call('settings.update', { patch: { mergeApproval: 'dashboard' } });
    const { agentId } = await daemon.call('agents.spawn', { repoPath: repo, task: '@@write a.txt a' });
    const { agents } = await daemon.call('agents.wait', { agentIds: [agentId], timeoutSeconds: 20 });
    const merge = JSON.stringify({ agentId, expectedCommit: agents[0].commit });
    await expect(daemon.call('agents.merge', JSON.parse(merge))).rejects.toThrow(/tableau de bord/);
    expect((await send('/api/agents.merge', { cookie, origin: origin(), 'x-csrf-token': csrf }, 'POST', merge)).body).toContain(
      '"merged":true',
    );
    removeDir(repo);
  });

  it('masque les secrets rendus par un agent, y compris dans les journaux', async () => {
    const repo = createRepo();
    const secret = 'sk-abcdefghijklmnopqrstuvwxyz123456';
    const { agentId } = await daemon.call('agents.spawn', { repoPath: repo, task: 'x' });
    await daemon.call('agents.wait', { agentIds: [agentId], timeoutSeconds: 20 });
    await daemon.call('agents.send', { agentId, message: `@@fail Invalid request ${secret}` });
    const { agents } = await daemon.call('agents.wait', { agentIds: [agentId], timeoutSeconds: 20 });
    expect(agents[0].error.message).toContain('[masqué]');
    expect(readFileSync(join(daemon.dataDir, 'daemon.log'), 'utf8')).not.toContain(secret);
    removeDir(repo);
  });

  it('rejoue les événements manqués après une coupure du flux', async () => {
    const stream = async (since: number): Promise<string> => {
      const response = await fetch(`${origin()}/api/events`, {
        headers: { cookie, 'last-event-id': String(since) },
        signal: AbortSignal.timeout(1000),
      });
      let text = '';
      try {
        for await (const chunk of response.body ?? []) text += new TextDecoder().decode(chunk as Uint8Array);
      } catch {
        // Fin voulue du test.
      }
      return text;
    };
    const all = [...(await stream(0)).matchAll(/^id: (\d+)$/gm)].map((match) => Number(match[1]));
    expect(all.length).toBeGreaterThan(5);
    const middle = all[3] ?? 0;
    const rest = [...(await stream(middle)).matchAll(/^id: (\d+)$/gm)].map((match) => Number(match[1]));
    expect(rest).toEqual(all.slice(4));
  });
});
