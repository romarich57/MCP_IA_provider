export type AppErrorCode =
  | 'NOT_FOUND'
  | 'INVALID_INPUT'
  | 'INVALID_STATE'
  | 'APPROVAL_REQUIRED'
  | 'PERMISSION_DENIED'
  | 'GIT_ERROR'
  | 'CONFLICT'
  | 'PROVIDER_UNAVAILABLE'
  | 'RECURSION_BLOCKED'
  | 'LIMIT_EXCEEDED'
  | 'DAEMON_ERROR';

/** Erreur attendue, dont le message peut être montré à l'utilisateur ou au modèle principal. */
export class AppError extends Error {
  readonly code: AppErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: AppErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.details = details;
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
