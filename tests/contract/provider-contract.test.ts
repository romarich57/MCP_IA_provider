import { describe, expect, it } from 'vitest';
import type { AgentEvent, TurnRequest } from '../../src/domain/ports/provider.ts';
import { ClaudeProvider } from '../../src/infrastructure/providers/claude/claude-provider.ts';
import { createClaudeTranslator } from '../../src/infrastructure/providers/claude/claude-events.ts';
import { CodexProvider } from '../../src/infrastructure/providers/codex/codex-provider.ts';
import { createCodexTranslator } from '../../src/infrastructure/providers/codex/codex-events.ts';
import { choosesWindowsSandbox, windowsSandboxArgs } from '../../src/infrastructure/providers/codex/windows-sandbox.ts';
import { permissionRules } from '../../src/infrastructure/providers/opencode/opencode-turn.ts';
import { NodeProcessManager } from '../../src/infrastructure/processes/process-manager.ts';

// Lignes relevées avec codex-cli 0.180.0 et Claude Code 2.1.358.
const CODEX = [
  { type: 'thread.started', thread_id: '01a2beca-d595-7a72-b6a4-3dd1cc956f6b' },
  { type: 'item.completed', item: { id: 'item_0', type: 'error', message: 'Model metadata not found', severity: 'warning' } },
  { type: 'turn.started' },
  { type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text: 'Bonjour' } },
  { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } },
];
const CLAUDE = [
  { type: 'system', subtype: 'init', session_id: '0b923547-1a2a-4185-b26a-9ad90fc76f21', tools: ['Read'] },
  { type: 'assistant', message: { content: [{ type: 'text', text: 'Bonjour' }] }, parent_tool_use_id: null },
  { type: 'result', subtype: 'success', is_error: false, result: 'Bonjour', session_id: '0b923547-1a2a-4185-b26a-9ad90fc76f21' },
];
const request = (extra: Partial<TurnRequest> = {}): TurnRequest => ({
  agentId: 'agent-1',
  nativeSessionId: null,
  prompt: 'SECRET DU PROMPT',
  cwd: '/w',
  model: null,
  readOnly: false,
  allowCommands: false,
  signal: new AbortController().signal,
  ...extra,
});
const processes = new NodeProcessManager();

describe.each([
  ['codex', createCodexTranslator, CODEX],
  ['claude', createClaudeTranslator, CLAUDE],
] as const)('traduction du flux %s', (_name, create, lines) => {
  it('annonce la session, puis un seul événement final', () => {
    const translate = create();
    const events = lines.flatMap((line): AgentEvent[] => translate(line));
    expect(events[0]?.type).toBe('session');
    expect(events.at(-1)).toEqual({ type: 'completed', text: 'Bonjour' });
    expect(events.filter((event) => event.type === 'completed' || event.type === 'failed')).toHaveLength(1);
  });
  it('ignore les lignes inconnues', () => {
    expect(create()({ type: 'nouveau.type', x: 1 })).toEqual([]);
    expect(create()({})).toEqual([]);
  });
});

describe('erreurs des flux', () => {
  it('Codex : turn.failed', () => {
    expect(createCodexTranslator()({ type: 'turn.failed', error: { message: '429 Too Many Requests' } })).toMatchObject([
      { type: 'failed', error: { code: 'RATE_LIMIT' } },
    ]);
  });
  it('Claude : is_error l’emporte sur subtype', () => {
    expect(
      createClaudeTranslator()({ type: 'result', subtype: 'success', is_error: true, api_error_status: 401, result: 'Invalid API key' }),
    ).toMatchObject([{ type: 'failed', error: { code: 'AUTH_REQUIRED' } }]);
  });
});

describe('heure de reprise donnée par Claude Code', () => {
  it('reprend resetsAt seulement après un refus', () => {
    for (const [status, resetAt] of [
      ['rejected', 1_800_000_000_000],
      ['allowed_warning', undefined],
    ] as const) {
      const translate = createClaudeTranslator();
      expect(translate({ type: 'rate_limit_event', rate_limit_info: { status, resetsAt: 1_800_000_000 } })).toEqual([]);
      const [event] = translate({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your session limit" });
      expect(event?.type === 'failed' && event.error.resetAt).toBe(resetAt);
    }
  });
});

describe('arguments des CLIs', () => {
  const codex = new CodexProvider(processes, () => 'codex');
  const claude = new ClaudeProvider(processes, () => 'claude');
  it('ne met jamais le prompt dans les arguments, visibles des autres processus', () => {
    for (const args of [codex.buildArgs(request()), claude.buildArgs(request())]) expect(args.join(' ')).not.toContain('SECRET');
  });
  it('n’utilise jamais les options qui désactivent les protections', () => {
    for (const readOnly of [true, false]) {
      const all = [
        ...codex.buildArgs(request({ readOnly, allowCommands: true })),
        ...claude.buildArgs(request({ readOnly, allowCommands: true })),
      ].join(' ');
      expect(all).not.toMatch(/dangerously|danger-full-access|bypassPermissions|skip-permissions/);
    }
  });
  it('impose la lecture seule par le moteur', () => {
    expect(codex.buildArgs(request({ readOnly: true })).join(' ')).toContain('--sandbox read-only');
    expect(claude.buildArgs(request({ readOnly: true })).join(' ')).toContain('--tools Read,Glob,Grep');
    expect(permissionRules(true, true)[0]).toEqual({ permission: '*', pattern: '*', action: 'deny' });
  });
  it('reprend la session et coupe l’orchestrateur dans Codex', () => {
    expect(codex.buildArgs(request({ nativeSessionId: 'abc' }), ['orchestrator']).join(' ')).toMatch(
      /mcp_servers\.orchestrator\.enabled=false.*resume --json abc -$/,
    );
    expect(claude.buildArgs(request({ nativeSessionId: 'abc' })).join(' ')).toContain('--resume abc');
  });
});

describe('bac à sable Windows de Codex', () => {
  it('est activé seulement sous Windows, et jamais contre un choix existant', () => {
    expect(windowsSandboxArgs('linux')).toEqual([]);
    expect(windowsSandboxArgs('win32', { CODEX_HOME: '/absent' })).toEqual(['--config', 'windows.sandbox="unelevated"']);
    expect(choosesWindowsSandbox('model = "x"\n[windows]\nsandbox = "elevated"\n')).toBe(true);
    expect(choosesWindowsSandbox('windows.sandbox = "elevated"')).toBe(true);
    expect(choosesWindowsSandbox('[autre]\nsandbox = "x"\n[windows]\nx = 1\n# sandbox = "elevated"')).toBe(false);
  });
});
