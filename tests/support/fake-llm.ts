import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Faux modèle local pour les API OpenAI Responses, OpenAI Chat et Anthropic Messages.
 * Il permet de faire tourner les vrais CLIs sans compte ni quota. Il obéit à des directives du dernier message :
 *   @@write <fichier> <contenu>   @@bash <commande>   @@ask <question>   @@sleep <ms>   @@http <code> <message>
 *   @@end {json du bloc final}   @@mcp <outil> {arguments}  (quand le CLI sert de pilote)
 * Un relecteur demande une correction tant que le diff contient « BUG ».
 */
export interface FakeLlm {
  url: string;
  requests: { path: string; tools: string[]; prompt: string; outputs: string[] }[];
  close(): Promise<void>;
}

type Json = Record<string, any>;
type Action =
  | { tool: 'write'; path: string; content: string }
  | { tool: 'bash'; command: string }
  | { tool: 'ask'; question: string }
  | { tool: 'mcp'; name: string; input: Json };
interface Turn {
  prompt: string;
  toolResults: number;
  cwd: string;
  tools: string[];
}
type Reply = { action: Action } | { text: string };

const RULES = '## Rules for this turn';

const textOf = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part: Json) => (typeof part === 'string' ? part : (part.text ?? ''))).join('\n')
      : '';

function readTurn(path: string, body: Json): Turn {
  const entries: { prompt?: string; tool?: true }[] = [];
  if (path.includes('/responses')) {
    for (const item of body.input ?? []) {
      if (item.type === 'function_call_output') entries.push({ tool: true });
      else if (item.role === 'user') entries.push({ prompt: textOf(item.content) });
    }
  } else {
    for (const message of body.messages ?? []) {
      if (message.role === 'tool') entries.push({ tool: true });
      if (message.role !== 'user') continue;
      const results = Array.isArray(message.content) ? message.content.filter((part: Json) => part.type === 'tool_result') : [];
      for (const _ of results) entries.push({ tool: true });
      entries.push({ prompt: textOf(message.content) });
    }
  }
  const start = entries.findLastIndex((entry) => entry.prompt?.includes(RULES) || entry.prompt?.includes('@@mcp'));
  const everything = JSON.stringify(body);
  let prompt = entries[start]?.prompt ?? '';
  // Tour repris après une coupure : finir la tâche précédente, comme le ferait un vrai modèle.
  if (prompt.includes('Your previous turn was interrupted')) {
    prompt = (entries.slice(0, start).findLast((entry) => entry.prompt?.includes('@@'))?.prompt ?? prompt).replace(/@@sleep \d+/, '');
  }
  return {
    prompt,
    toolResults: entries.slice(start + 1).filter((entry) => entry.tool).length,
    cwd: (/(?:working directory|<cwd>):?\s*((?:[^\s<"\\]|\\\\)+)/i.exec(everything)?.[1] ?? '').replaceAll('\\\\', '\\'),
    tools: (body.tools ?? []).flatMap((tool: Json) =>
      // Codex range les outils MCP dans des espaces de noms.
      tool.type === 'namespace'
        ? tool.tools.map((item: Json) => `${tool.name}/${item.name}`)
        : [tool.name ?? tool.function?.name ?? tool.type],
    ),
  };
}

function decide(turn: Turn): Reply {
  const block = (value: Json): Reply => ({ text: `Voici le résultat.\n\`\`\`orchestrator\n${JSON.stringify(value)}\n\`\`\`` });
  if (turn.prompt.includes('"requiresChanges"')) {
    const bug = [...turn.prompt.matchAll(/^\+\+\+ b\/(.+)\n(?:(?!^diff )[\s\S])*?^\+.*BUG/gm)][0];
    return bug
      ? block({
          status: 'done',
          summary: 'À corriger',
          requiresChanges: true,
          issues: [{ severity: 'major', description: 'Contient BUG', file: bug[1], line: 1 }],
        })
      : block({ status: 'done', summary: 'Correct', requiresChanges: false, issues: [] });
  }
  const plan = /@@plan (.+)/.exec(turn.prompt)?.[1];
  if (plan) return block({ status: 'done', summary: 'Plan', tasks: JSON.parse(plan) });
  const fix = turn.prompt.includes('Fix the problems below') ? /Contient BUG \(([^:)]+)/.exec(turn.prompt)?.[1] : null;
  const actions: Action[] = fix
    ? [{ tool: 'write', path: fix, content: 'FIXED' }]
    : [...turn.prompt.matchAll(/^@@(write|bash|ask|mcp) (.+)$/gm)].map((match): Action => {
        const rest = match[2] ?? '';
        if (match[1] === 'bash') return { tool: 'bash', command: rest };
        if (match[1] === 'ask') return { tool: 'ask', question: rest };
        const [path = '', ...content] = rest.split(' ');
        if (match[1] === 'mcp') return { tool: 'mcp', name: path, input: JSON.parse(content.join(' ')) };
        return { tool: 'write', path, content: content.join(' ') };
      });
  const next = actions[turn.toolResults];
  if (next) return { action: next };
  const end = /@@end (.+)/.exec(turn.prompt)?.[1];
  return block(end ? JSON.parse(end) : { status: 'done', summary: 'Terminé' });
}

function toolCall(action: Action, turn: Turn): { name: string; input: Json } {
  if (action.tool === 'mcp')
    return {
      name: turn.tools.find((name) => name.includes('orchestrator') && name.endsWith(action.name)) ?? `mcp__orchestrator__${action.name}`,
      input: action.input,
    };
  const has = (name: string): boolean => turn.tools.includes(name);
  const absolute = action.tool === 'write' ? `${turn.cwd}/${action.path}` : '';
  if (has('exec_command'))
    return {
      name: 'exec_command',
      input: {
        cmd:
          action.tool === 'write'
            ? process.platform === 'win32'
              ? `[IO.File]::WriteAllText("$PWD\\${action.path}", '${action.content}' + [char]10)`
              : `printf '%s\\n' '${action.content}' > '${action.path}'`
            : action.tool === 'bash'
              ? action.command
              : 'true',
      },
    };
  if (action.tool === 'write')
    return has('Write')
      ? { name: 'Write', input: { file_path: absolute, content: `${action.content}\n` } }
      : { name: 'write', input: { filePath: absolute, content: `${action.content}\n` } };
  if (action.tool === 'bash') return { name: has('Bash') ? 'Bash' : 'bash', input: { command: action.command, description: 'test' } };
  return {
    name: 'question',
    input: {
      questions: [
        {
          question: action.question,
          header: 'Question',
          options: [
            { label: 'Oui', description: 'oui' },
            { label: 'Non', description: 'non' },
          ],
        },
      ],
    },
  };
}

function splitNamespace(name: string): { name: string; namespace?: string } {
  const [namespace, inner] = name.split('/');
  return inner ? { name: inner, namespace } : { name };
}

function send(response: ServerResponse, path: string, body: Json, reply: Reply, turn: Turn): void {
  const id = Math.random().toString(36).slice(2, 12);
  const call = 'action' in reply ? toolCall(reply.action, turn) : null;
  const text = 'text' in reply ? reply.text : '';
  const event = (name: string | null, data: Json): void =>
    void response.write(`${name ? `event: ${name}\n` : ''}data: ${JSON.stringify(data)}\n\n`);
  if (path.includes('/responses')) {
    response.setHeader('content-type', 'text/event-stream');
    event('response.created', { type: 'response.created', response: { id } });
    const item = call
      ? { type: 'function_call', ...splitNamespace(call.name), arguments: JSON.stringify(call.input), call_id: `call_${id}` }
      : { type: 'message', role: 'assistant', id: `msg_${id}`, content: [{ type: 'output_text', text }] };
    event('response.output_item.done', { type: 'response.output_item.done', output_index: 0, item });
    event('response.completed', {
      type: 'response.completed',
      response: {
        id,
        usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 },
      },
    });
  } else if (path.includes('/chat/completions')) {
    response.setHeader('content-type', 'text/event-stream');
    const chunk = (delta: Json, finish: string | null): void =>
      event(null, {
        id,
        object: 'chat.completion.chunk',
        created: 1,
        model: 'fake',
        choices: [{ index: 0, delta, finish_reason: finish }],
      });
    if (call)
      chunk(
        {
          role: 'assistant',
          tool_calls: [
            { index: 0, id: `call_${id}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.input) } },
          ],
        },
        null,
      );
    else chunk({ role: 'assistant', content: text }, null);
    chunk({}, call ? 'tool_calls' : 'stop');
    response.write('data: [DONE]\n\n');
  } else {
    const stop = call ? 'tool_use' : 'end_turn';
    const content = call ? { type: 'tool_use', id: `toolu_${id}`, name: call.name, input: call.input } : { type: 'text', text };
    const message = {
      id: `msg_${id}`,
      type: 'message',
      role: 'assistant',
      model: body.model,
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    };
    if (!body.stream) {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ ...message, content: [content], stop_reason: stop }));
      return;
    }
    response.setHeader('content-type', 'text/event-stream');
    event('message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } });
    event('content_block_start', {
      type: 'content_block_start',
      index: 0,
      content_block: call ? { ...content, input: {} } : { type: 'text', text: '' },
    });
    event('content_block_delta', {
      type: 'content_block_delta',
      index: 0,
      delta: call ? { type: 'input_json_delta', partial_json: JSON.stringify(call.input) } : { type: 'text_delta', text },
    });
    event('content_block_stop', { type: 'content_block_stop', index: 0 });
    event('message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 2 } });
    event('message_stop', { type: 'message_stop' });
  }
  response.end();
}

/** Résultats d'outils, pour comprendre un échec. */
function outputsOf(body: Json): string[] {
  return (body.input ?? []).filter((item: Json) => item.type === 'function_call_output').map((item: Json) => JSON.stringify(item.output));
}

async function handle(request: IncomingMessage, response: ServerResponse, requests: FakeLlm['requests']): Promise<void> {
  let raw = '';
  for await (const chunk of request) raw += String(chunk);
  const path = (request.url ?? '').split('?')[0] ?? '';
  if (request.method !== 'POST' || !/\/(responses|chat\/completions|messages)$/.test(path)) {
    response.setHeader('content-type', 'application/json');
    response.end('{}');
    return;
  }
  const body = JSON.parse(raw) as Json;
  const turn = readTurn(path, body);
  if (turn.prompt) requests.push({ path, tools: turn.tools, prompt: turn.prompt, outputs: outputsOf(body) });
  const failure = /@@http (\d+) (.+)/.exec(turn.prompt);
  if (failure) {
    response.writeHead(Number(failure[1]), { 'content-type': 'application/json' });
    response.end(JSON.stringify({ type: 'error', error: { type: 'error', message: failure[2] } }));
    return;
  }
  const sleep = /@@sleep (\d+)/.exec(turn.prompt)?.[1];
  if (sleep) await new Promise((resolve) => setTimeout(resolve, Number(sleep)));
  send(response, path, body, decide(turn), turn);
}

export async function startFakeLlm(): Promise<FakeLlm> {
  const requests: FakeLlm['requests'] = [];
  const server = createServer((request, response) => {
    handle(request, response, requests).catch((error: unknown) => {
      response.statusCode = 500;
      response.end(String(error));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
