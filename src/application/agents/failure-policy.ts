import type { AgentTarget } from '../../domain/model/agent-session.ts';
import { isRetryable, isWaitable, type ProviderError } from '../../domain/model/provider-error.ts';

export type FailureDecision =
  | { action: 'retry'; delayMs: number }
  | { action: 'fallback'; target: AgentTarget; remaining: AgentTarget[] }
  | { action: 'wait'; until: number }
  | { action: 'fail' };

export interface FailureInput {
  error: ProviderError;
  attempts: number;
  maxRetries: number;
  fallbacks: readonly AgentTarget[];
  quotaRetryMs: number;
  now: number;
  random?: () => number;
}

const BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 60_000;

/** Attente exponentielle, avec une part aléatoire pour ne pas réessayer tous en même temps. */
export function backoffMs(attempts: number, random: () => number = Math.random): number {
  const ceiling = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.max(0, attempts - 1));
  return Math.round(ceiling / 2 + (ceiling / 2) * random());
}

export function decideFailure(input: FailureInput): FailureDecision {
  const { error, attempts, maxRetries, fallbacks, quotaRetryMs, now } = input;
  // Réessayer avant l'heure annoncée ne ferait qu'échouer de nouveau.
  const announced = error.resetAt !== undefined && isWaitable(error.code);
  if (isRetryable(error.code) && attempts < maxRetries && !announced)
    return { action: 'retry', delayMs: backoffMs(attempts, input.random) };
  const [target, ...remaining] = fallbacks;
  // Un refus de permission ne se contourne pas en changeant de moteur.
  if (target && error.code !== 'PERMISSION_DENIED') return { action: 'fallback', target, remaining };
  if (isWaitable(error.code)) return { action: 'wait', until: error.resetAt ?? now + quotaRetryMs };
  return { action: 'fail' };
}
