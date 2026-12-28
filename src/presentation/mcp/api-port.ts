import type { ApiInput, ApiMethod } from '../api/schemas.ts';

/** Accès à l'orchestrateur, par IPC (stdio) ou directement (HTTP). */
export interface OrchestratorPort {
  call<M extends ApiMethod>(method: M, params: ApiInput<M>, signal: AbortSignal): Promise<unknown>;
}

export interface McpServerOptions extends OrchestratorPort {
  /** Dépôt utilisé quand le modèle n'en précise pas. */
  defaultRepo?: string;
}
