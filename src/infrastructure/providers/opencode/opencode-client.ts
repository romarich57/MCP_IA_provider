import { AppError } from '../../../domain/model/app-error.ts';
import type { NativeSessionStatus } from '../../../domain/ports/provider.ts';
import { asRecord, asString, type JsonRecord } from '../cli-turn.ts';

/** Large : le premier appel dans un dossier initialise tout l'espace de travail d'OpenCode. */
const REQUEST_TIMEOUT_MS = 120_000;

export interface OpenCodeEndpoint {
  url: string;
  password: string | null;
}

export interface PermissionRule {
  permission: string;
  pattern: string;
  action: 'allow' | 'deny' | 'ask';
}

/** Client minimal de l'API HTTP officielle d'OpenCode Serve. */
export class OpenCodeClient {
  constructor(private readonly endpoint: OpenCodeEndpoint) {}

  async health(): Promise<string | null> {
    const body = asRecord(await this.json('GET', '/global/health', null));
    return body?.healthy === true ? asString(body.version) : null;
  }

  async createSession(cwd: string, title: string, permission: readonly PermissionRule[]): Promise<string> {
    const session = asRecord(await this.json('POST', '/session', cwd, { title, permission }));
    const id = asString(session?.id);
    if (!id) throw new AppError('PROVIDER_UNAVAILABLE', "OpenCode n'a pas renvoyé d'identifiant de session");
    return id;
  }

  async prompt(sessionId: string, cwd: string, text: string, model: string | null): Promise<void> {
    const [providerID, ...rest] = (model ?? '').split('/');
    const modelID = rest.join('/');
    await this.json('POST', `/session/${sessionId}/prompt_async`, cwd, {
      parts: [{ type: 'text', text }],
      ...(providerID && modelID ? { model: { providerID, modelID } } : {}),
    });
  }

  async status(sessionId: string, cwd: string): Promise<NativeSessionStatus> {
    const response = await this.request('GET', `/session/${sessionId}`, cwd);
    if (response.status === 404) return 'missing';
    const statuses = asRecord(await this.json('GET', '/session/status', cwd)) ?? {};
    const type = asRecord(statuses[sessionId])?.type;
    // Une session au repos disparaît de cette liste.
    return type === 'busy' || type === 'retry' ? 'running' : 'idle';
  }

  async abort(sessionId: string, cwd: string): Promise<void> {
    await this.json('POST', `/session/${sessionId}/abort`, cwd);
  }

  async messages(sessionId: string, cwd: string): Promise<JsonRecord[]> {
    const list = await this.json('GET', `/session/${sessionId}/message`, cwd);
    return Array.isArray(list) ? list.map(asRecord).filter((item) => item !== null) : [];
  }

  async answerQuestion(requestId: string, answer: string, cwd: string): Promise<void> {
    await this.json('POST', `/question/${requestId}/reply`, cwd, { answers: [[answer]] });
  }

  async rejectPermission(requestId: string, cwd: string, message: string): Promise<void> {
    await this.json('POST', `/permission/${requestId}/reply`, cwd, { reply: 'reject', message });
  }

  /** Providers et modèles configurés. Le champ `key` éventuel de la réponse n'est jamais repris. */
  async models(): Promise<{ providers: string[]; models: string[] }> {
    const body = asRecord(await this.json('GET', '/config/providers', null));
    const providers = Array.isArray(body?.providers) ? body.providers.map(asRecord).filter((item) => item !== null) : [];
    const models = providers.flatMap((provider) =>
      Object.keys(asRecord(provider.models) ?? {}).map((model) => `${asString(provider.id) ?? ''}/${model}`),
    );
    return { providers: providers.map((provider) => asString(provider.name) ?? asString(provider.id) ?? '?'), models };
  }

  async *events(cwd: string, signal: AbortSignal, onOpen: () => void): AsyncGenerator<JsonRecord> {
    const response = await this.request('GET', '/event', cwd, undefined, signal);
    if (!response.ok || !response.body) throw new AppError('PROVIDER_UNAVAILABLE', `Flux OpenCode refusé (${response.status})`);
    onOpen();
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk as Uint8Array, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? '';
      for (const block of blocks) {
        const data = block
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        const event = data ? asRecord(JSON.parse(data)) : null;
        if (event) yield event;
      }
    }
  }

  private async json(method: string, path: string, cwd: string | null, body?: unknown): Promise<unknown> {
    const response = await this.request(method, path, cwd, body, AbortSignal.timeout(REQUEST_TIMEOUT_MS));
    const text = await response.text();
    if (!response.ok) throw new AppError('PROVIDER_UNAVAILABLE', `OpenCode ${response.status} sur ${path} : ${text.slice(0, 500)}`);
    return text ? (JSON.parse(text) as unknown) : null;
  }

  private request(method: string, path: string, cwd: string | null, body?: unknown, signal?: AbortSignal): Promise<Response> {
    const url = new URL(path, this.endpoint.url);
    if (cwd) url.searchParams.set('directory', cwd);
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.endpoint.password) headers.authorization = `Basic ${Buffer.from(`opencode:${this.endpoint.password}`).toString('base64')}`;
    return fetch(url, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), ...(signal ? { signal } : {}) });
  }
}
