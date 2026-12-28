import { errorMessage } from '../../../domain/model/app-error.ts';
import { classifyProviderError, type ProviderError } from '../../../domain/model/provider-error.ts';
import type { AgentEvent, TurnRequest } from '../../../domain/ports/provider.ts';
import { asRecord, asString, firstLine, type JsonRecord } from '../cli-turn.ts';
import type { OpenCodeClient, PermissionRule } from './opencode-client.ts';

const OWN_TOOLS = ['spawn_agent', 'send_message', 'run_workflow', 'merge_agent', 'cancel_agent', 'resume_workflow'];

/** Règles appliquées par OpenCode lui-même. La dernière règle qui correspond l'emporte. */
export function permissionRules(readOnly: boolean, allowCommands: boolean): PermissionRule[] {
  const rule = (permission: string, action: PermissionRule['action']): PermissionRule => ({ permission, pattern: '*', action });
  if (readOnly) {
    return [
      rule('*', 'deny'),
      ...['read', 'glob', 'grep', 'list', 'question'].map((name) => rule(name, 'allow')),
      rule('external_directory', 'deny'),
    ];
  }
  return [
    rule('question', 'allow'),
    rule('bash', allowCommands ? 'allow' : 'deny'),
    rule('task', 'deny'),
    rule('external_directory', 'deny'),
    // Un sous-agent ne doit pas rappeler cet orchestrateur.
    ...OWN_TOOLS.map((name) => rule(`*_${name}`, 'deny')),
  ];
}

export async function* runOpenCodeTurn(client: OpenCodeClient, request: TurnRequest): AsyncGenerator<AgentEvent> {
  const stream = new AbortController();
  const signal = AbortSignal.any([request.signal, stream.signal]);
  let sessionId: string | null = request.nativeSessionId;
  try {
    sessionId ??= await client.createSession(
      request.cwd,
      `Orchestrateur ${request.agentId}`,
      permissionRules(request.readOnly, request.allowCommands),
    );
    const session = sessionId;
    yield { type: 'session', nativeSessionId: session };
    let error: ProviderError | null = null;
    let started: Promise<void> | null = null;
    // Le flux doit être ouvert avant l'envoi, sinon les premiers événements sont perdus.
    const events = client.events(request.cwd, signal, () => {
      started = client.prompt(session, request.cwd, request.prompt, request.model);
      started.catch(() => stream.abort());
    });
    try {
      for await (const event of events) {
        const properties = asRecord(event.properties) ?? {};
        if (properties.sessionID !== session) continue;
        if (event.type === 'session.idle') break;
        if (event.type === 'session.error') error = toError(asRecord(properties.error));
        else if (event.type === 'permission.asked') yield* rejectPermission(client, request.cwd, properties);
        else yield* translate(String(event.type), properties);
      }
    } catch (streamError) {
      await (started as Promise<void> | null);
      if (request.signal.aborted) throw streamError;
      if (!(await waitUntilIdle(client, session, request))) throw streamError;
    }
    await (started as Promise<void> | null);
    if (error) yield { type: 'failed', error };
    else yield await readResult(client, session, request.cwd);
  } catch (error) {
    if (request.signal.aborted && sessionId) await client.abort(sessionId, request.cwd).catch(() => undefined);
    yield { type: 'failed', error: classifyProviderError(errorMessage(error), 'NETWORK_ERROR') };
  } finally {
    stream.abort();
  }
}

/** Si le flux est coupé, suivre la session par son état : elle continue côté serveur. */
async function waitUntilIdle(client: OpenCodeClient, session: string, request: TurnRequest): Promise<boolean> {
  while (!request.signal.aborted) {
    const status = await client.status(session, request.cwd);
    if (status !== 'running') return status === 'idle';
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return false;
}

async function* rejectPermission(client: OpenCodeClient, cwd: string, properties: JsonRecord): AsyncGenerator<AgentEvent> {
  const id = asString(properties.id);
  if (!id) return;
  await client.rejectPermission(id, cwd, "Refusé par la politique de l'orchestrateur. Continue sans cette action ou signale le blocage.");
  yield { type: 'progress', text: `Action refusée : ${asString(properties.permission) ?? 'permission'}` };
}

function* translate(type: string, properties: JsonRecord): Generator<AgentEvent> {
  if (type === 'question.asked') {
    const questions = Array.isArray(properties.questions) ? properties.questions.map(asRecord) : [];
    const requestId = asString(properties.id);
    const first = questions[0];
    if (!requestId || !first) return;
    const options = Array.isArray(first.options) ? first.options.map((option) => asString(asRecord(option)?.label) ?? '') : [];
    const text = questions.map((question) => asString(question?.question) ?? '').join('\n');
    yield { type: 'question', requestId, text, options: options.filter((option) => option !== '') };
  } else if (type === 'message.part.updated') {
    const part = asRecord(properties.part);
    const state = asRecord(part?.state);
    if (part?.type === 'tool' && state?.status === 'running') {
      const input = asRecord(state.input) ?? {};
      const target = asString(input.filePath) ?? asString(input.command) ?? asString(input.pattern) ?? '';
      yield { type: 'progress', text: `${asString(part.tool) ?? 'outil'} ${firstLine(target)}`.trim() };
    }
  } else if (type === 'session.status') {
    const status = asRecord(properties.status);
    if (status?.type === 'retry') yield { type: 'progress', text: `Nouvel essai du moteur : ${firstLine(asString(status.message) ?? '')}` };
  }
}

async function readResult(client: OpenCodeClient, session: string, cwd: string): Promise<AgentEvent> {
  const last = (await client.messages(session, cwd)).findLast((message) => asRecord(message.info)?.role === 'assistant');
  const failure = asRecord(asRecord(last?.info)?.error);
  if (failure) return { type: 'failed', error: toError(failure) };
  const parts = Array.isArray(last?.parts) ? last.parts.map(asRecord) : [];
  const text = parts
    .filter((part) => part?.type === 'text' && part.synthetic !== true)
    .map((part) => asString(part?.text) ?? '')
    .join('\n');
  return { type: 'completed', text };
}

function toError(error: JsonRecord | null): ProviderError {
  const data = asRecord(error?.data);
  const status = typeof data?.statusCode === 'number' ? `${data.statusCode} ` : '';
  return classifyProviderError(`${asString(error?.name) ?? ''} ${status}${asString(data?.message) ?? ''}`);
}
