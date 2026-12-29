import { describe, expect, it } from 'vitest';
import { backoffMs, decideFailure } from '../../src/application/agents/failure-policy.ts';
import { composePrompt } from '../../src/application/agents/prompt-composer.ts';
import { parseOutcome } from '../../src/application/agents/outcome-parser.ts';
import { parseCommandLine } from '../../src/application/changes/command-line.ts';
import { evaluateCondition } from '../../src/application/workflows/condition.ts';
import { parseWorkflow, taskSteps } from '../../src/application/workflows/definition.ts';
import type { AgentMessage } from '../../src/domain/model/agent-message.ts';
import type { AgentSession } from '../../src/domain/model/agent-session.ts';
import { AGENT_STATES, assertTransition, canTransition } from '../../src/domain/model/agent-state.ts';
import { classifyProviderError, type ProviderErrorCode } from '../../src/domain/model/provider-error.ts';
import { parseResetTime } from '../../src/domain/model/reset-time.ts';
import { redact } from '../../src/domain/model/redact.ts';

describe('machine à états', () => {
  it('interdit les transitions impossibles', () => {
    expect(() => assertTransition('COMPLETED', 'WORKING')).toThrow(/interdite/);
    expect(() => assertTransition('CREATED', 'COMPLETED')).toThrow();
    expect(canTransition('COMPLETED', 'QUEUED')).toBe(true);
  });
  it('ne sort jamais de CANCELLED', () => {
    expect(AGENT_STATES.some((state) => canTransition('CANCELLED', state))).toBe(false);
  });
});

describe('erreurs des providers', () => {
  it.each<[string, ProviderErrorCode]>([
    ['429 insufficient_quota: You exceeded your current quota', 'QUOTA_EXCEEDED'],
    ["You've hit your usage limit", 'QUOTA_EXCEEDED'],
    ['429 Too Many Requests', 'RATE_LIMIT'],
    ['529 Overloaded', 'RATE_LIMIT'],
    ['OAuth token has expired', 'AUTH_EXPIRED'],
    ['Not logged in. Please run /login', 'AUTH_REQUIRED'],
    ['The model gpt-x does not exist', 'MODEL_UNAVAILABLE'],
    ['fetch failed', 'NETWORK_ERROR'],
    ['503 Service Unavailable', 'NETWORK_ERROR'],
    ['403 Forbidden', 'PERMISSION_DENIED'],
    ['quelque chose', 'UNKNOWN_ERROR'],
  ])('%s → %s', (message, code) => {
    expect(classifyProviderError(message).code).toBe(code);
  });
});

describe('décision après un échec', () => {
  const base = { attempts: 1, maxRetries: 3, fallbacks: [], quotaRetryMs: 1000, now: 5000, random: () => 0.5 };
  const target = { provider: 'codex', model: null };
  it('réessaie une erreur passagère, avec une attente croissante', () => {
    expect(decideFailure({ ...base, error: { code: 'NETWORK_ERROR', message: '' } })).toEqual({ action: 'retry', delayMs: 750 });
    expect(backoffMs(4, () => 0)).toBe(4000);
    expect(backoffMs(50, () => 1)).toBe(60_000);
  });
  it('change de moteur sur un quota, seulement si un secours est configuré', () => {
    const error = { code: 'QUOTA_EXCEEDED', message: '' } as const;
    expect(decideFailure({ ...base, error, fallbacks: [target] })).toEqual({ action: 'fallback', target, remaining: [] });
    expect(decideFailure({ ...base, error })).toEqual({ action: 'wait', until: 6000 });
    expect(decideFailure({ ...base, error: { ...error, resetAt: 9000 } })).toEqual({ action: 'wait', until: 9000 });
  });
  it('ne contourne pas un refus de permission', () => {
    expect(decideFailure({ ...base, error: { code: 'PERMISSION_DENIED', message: '' }, fallbacks: [target] })).toEqual({ action: 'fail' });
  });
});

describe('résultat d’un tour', () => {
  it('lit le dernier bloc valide', () => {
    const text =
      'Blabla\n```json\n{"a":1}\n```\n```orchestrator\n{"status":"done","summary":"ok","requiresChanges":true,"issues":[{"severity":"bizarre","description":"x"}]}\n```';
    expect(parseOutcome(text, 'm', 1)).toMatchObject({
      status: 'done',
      summary: 'ok',
      requiresChanges: true,
      structured: true,
      issues: [{ severity: 'major', file: null }],
    });
  });
  it('n’invente pas de verdict quand le format manque', () => {
    expect(parseOutcome('Tout est bon !', 'm', 1)).toMatchObject({ structured: false, requiresChanges: null, summary: 'Tout est bon !' });
  });
});

describe('commandes de test', () => {
  it('découpe sans shell', () => {
    expect(parseCommandLine('npm run "mon test" --flag=\'a b\'')).toEqual(['npm', 'run', 'mon test', '--flag=a b']);
  });
  it.each(['npm test; rm -rf /', 'a && b', 'a | b', 'echo $(id)', 'a > b', 'a `id`'])('refuse « %s »', (command) => {
    expect(() => parseCommandLine(command)).toThrow(/shell/);
  });
});

describe('conditions de workflow', () => {
  const scope = { review: { requiresChanges: true, count: 2, state: 'x' }, test: { failed: false } };
  it.each([
    ['review.requiresChanges', true],
    ['!review.requiresChanges', false],
    ['test.failed || review.requiresChanges', true],
    ['test.failed && review.requiresChanges', false],
    ['review.count == 2', true],
    ["review.state != 'x'", false],
    ['absent.champ', false],
  ])('%s = %s', (expression, expected) => {
    expect(evaluateCondition(expression, scope)).toBe(expected);
  });
  it('n’évalue pas de code', () => {
    expect(() => evaluateCondition('process.exit()', scope)).toThrow(/Condition invalide/);
    expect(() => evaluateCondition('constructor.constructor("x")()', scope)).toThrow();
  });
});

describe('définition de workflow', () => {
  const yaml = (steps: string): string => `name: t\nversion: 1\nsteps:\n${steps}`;
  it('enchaîne les étapes par défaut', () => {
    const definition = parseWorkflow(yaml('  - { id: a, action: execute }\n  - { id: b, action: review }'));
    expect(taskSteps(definition).map((step) => step.dependsOn)).toEqual([[], ['a']]);
  });
  it.each([
    ['une clé inconnue', '  - { id: a, action: execute, shell: x }'],
    ['une dépendance en avant', '  - { id: a, action: execute, dependsOn: [b] }\n  - { id: b, action: review }'],
    ['un identifiant en double', '  - { id: a, action: execute }\n  - { id: a, action: review }'],
    ['une condition inconnue', '  - { id: a, action: execute }\n  - { id: b, action: review, condition: z.x }'],
    ['aucun développement', '  - { id: a, action: review }'],
  ])('refuse %s', (_label, steps) => {
    expect(() => parseWorkflow(yaml(steps))).toThrow();
  });
});

describe('masquage des secrets', () => {
  it.each([
    'sk-abcdefghijklmnopqrstuvwxyz',
    'ghp_abcdefghijklmnopqrstuvwx',
    'Bearer abcdefghijklmnop',
    'OPENAI_API_KEY=abcdef123456',
    '"token": "abcdef123456"',
  ])('%s', (secret) => {
    expect(redact(`avant ${secret} après`)).toContain('[masqué]');
    expect(redact(secret)).not.toMatch(/abcdef/);
  });
  it('garde le texte normal', () => {
    expect(redact('La fonction token() renvoie 3')).toBe('La fonction token() renvoie 3');
  });
});

describe('heure de reprise d’un quota', () => {
  const now = new Date(2026, 11, 29, 14, 0).getTime();
  const at = (...parts: [number, number, number, number, number]): number => new Date(...parts).getTime() + 60_000;
  it.each<[string, number]>([
    ["You've hit your usage limit. Try again at 3:45 PM.", at(2026, 11, 29, 15, 45)],
    ["You've hit your usage limit or try again at Jan 2nd, 2027 9:05 AM.", at(2027, 0, 2, 9, 5)],
    ["You've hit your session limit · resets 1pm (Europe/Paris)", at(2026, 11, 30, 13, 0)],
    ["You've hit your weekly limit · resets Jan 3 at 10am", at(2027, 0, 3, 10, 0)],
    ['Rate limit reached. Try again in 1 hour 30 minutes', now + 5_400_000 + 60_000],
    ['Please try again in 12.5s.', now + 12_500 + 60_000],
  ])('%s', (message, expected) => {
    expect(parseResetTime(message, now)).toBe(expected);
  });
  it.each(['quota exceeded', 'resets 5', 'Try again at 27:00', 'try again in 400 days', 'Try again in a moment'])(
    'ne devine pas : %s',
    (message) => {
      expect(parseResetTime(message, now)).toBeUndefined();
    },
  );
  it('attend jusqu’à l’heure annoncée au lieu de réessayer', () => {
    const error = { code: 'RATE_LIMIT', message: '', resetAt: 9000 } as const;
    expect(decideFailure({ error, attempts: 1, maxRetries: 3, fallbacks: [], quotaRetryMs: 1, now: 5000 })).toEqual({
      action: 'wait',
      until: 9000,
    });
  });
});

describe('reprise d’un tour coupé', () => {
  it('répète toute la mission : la session a pu être créée sans l’avoir reçue', () => {
    const agent = { name: 'Développeur', kind: 'coder', instructions: 'CONSIGNES' } as AgentSession;
    const message = { type: 'TASK', content: 'MISSION' } as AgentMessage;
    const prompt = composePrompt({ agent, message, first: true, continuation: true, context: null });
    for (const text of ['CONSIGNES', 'interrupted', 'MISSION', '## Rules for this turn']) expect(prompt).toContain(text);
  });
});
