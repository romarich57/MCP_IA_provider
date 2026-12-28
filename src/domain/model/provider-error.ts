export const PROVIDER_ERROR_CODES = [
  'RATE_LIMIT',
  'QUOTA_EXCEEDED',
  'AUTH_REQUIRED',
  'AUTH_EXPIRED',
  'NETWORK_ERROR',
  'MODEL_UNAVAILABLE',
  'PERMISSION_DENIED',
  'PROCESS_CRASH',
  'TIMEOUT',
  'UNKNOWN_ERROR',
] as const;
export type ProviderErrorCode = (typeof PROVIDER_ERROR_CODES)[number];

export interface ProviderError {
  code: ProviderErrorCode;
  message: string;
  /** Heure de réinitialisation, seulement si le provider l'a donnée. */
  resetAt?: number;
}

const RETRYABLE: readonly ProviderErrorCode[] = ['RATE_LIMIT', 'NETWORK_ERROR', 'PROCESS_CRASH', 'TIMEOUT'];

export function isRetryable(code: ProviderErrorCode): boolean {
  return RETRYABLE.includes(code);
}

/** Erreurs pour lesquelles attendre a un sens quand aucun fallback n'est configuré. */
export function isWaitable(code: ProviderErrorCode): boolean {
  return code === 'QUOTA_EXCEEDED' || code === 'RATE_LIMIT';
}

const RULES: readonly (readonly [RegExp, ProviderErrorCode])[] = [
  [/\b(quota|usage limit|session limit|weekly limit|credit balance|insufficient_quota|billing|payment required|402)\b/i, 'QUOTA_EXCEEDED'],
  [/\b(rate.?limit\w*|too many requests|429|overloaded|529)\b/i, 'RATE_LIMIT'],
  [/\b(token|session|login|oauth)\b.{0,40}\bexpired\b/i, 'AUTH_EXPIRED'],
  [
    /\b(401|unauthorized|not logged in|authentication\w*|invalid api key|please run \/login|login required|ProviderAuthError)\b/i,
    'AUTH_REQUIRED',
  ],
  [
    /\bmodel\b.{0,60}\b(not found|not exist|unavailable|not supported|not available)\b|model_not_found|ProviderModelNotFound/i,
    'MODEL_UNAVAILABLE',
  ],
  [/\b(403|forbidden|permission denied|not permitted)\b/i, 'PERMISSION_DENIED'],
  [/\b(ECONN\w+|ENOTFOUND|EAI_AGAIN|network|fetch failed|socket|stream (?:disconnected|error)|connection|50[0234])\b/i, 'NETWORK_ERROR'],
  [/\b(timed? ?out|timeout)\b/i, 'TIMEOUT'],
];

/** Classe un message brut. L'ordre des règles compte : un quota est souvent renvoyé avec un code 429. */
export function classifyProviderError(raw: string, fallback: ProviderErrorCode = 'UNKNOWN_ERROR'): ProviderError {
  const message = raw.trim().slice(0, 2000) || 'Erreur sans message';
  const rule = RULES.find(([pattern]) => pattern.test(message));
  return { code: rule?.[1] ?? fallback, message };
}
