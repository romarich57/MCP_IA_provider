import type { ProviderError } from '../model/provider-error.ts';

export interface ProviderCapabilities {
  supportsSessionResume: boolean;
  supportsStreaming: boolean;
  supportsCancellation: boolean;
  supportsModelSelection: boolean;
  supportsReadOnlyMode: boolean;
  supportsAuthStatus: boolean;
  /** Le moteur peut recevoir la réponse à une question sans terminer son tour. */
  supportsInteractiveInput: boolean;
}

export type AgentEvent =
  | { type: 'session'; nativeSessionId: string }
  | { type: 'process'; pid: number }
  | { type: 'progress'; text: string }
  | { type: 'question'; requestId: string; text: string; options: string[] }
  | { type: 'completed'; text: string }
  | { type: 'failed'; error: ProviderError };

export interface TurnRequest {
  agentId: string;
  nativeSessionId: string | null;
  prompt: string;
  cwd: string;
  model: string | null;
  readOnly: boolean;
  allowCommands: boolean;
  signal: AbortSignal;
}

/** Flux d'un tour. Il se termine toujours par `completed` ou `failed`. */
export type IAgentEventStream = AsyncIterable<AgentEvent>;

export interface IAgentExecutor {
  runTurn(request: TurnRequest): IAgentEventStream;
}

export type NativeSessionStatus = 'idle' | 'running' | 'missing' | 'unknown';

/** Réservé aux moteurs dont les sessions vivent hors du processus lancé. */
export interface IAgentSessionManager {
  status(nativeSessionId: string, cwd: string): Promise<NativeSessionStatus>;
  abort(nativeSessionId: string, cwd: string): Promise<void>;
}

export interface IInteractiveInput {
  answer(requestId: string, answer: string, cwd: string): Promise<void>;
}

export interface ProviderDetection {
  installed: boolean;
  version: string | null;
  location: string | null;
  detail: string | null;
}

export interface IProviderDiscovery {
  detect(): Promise<ProviderDetection>;
  /** Vide si le moteur n'expose pas sa liste de modèles. */
  listModels(): Promise<string[]>;
}

export type AuthStatus =
  | { state: 'authenticated'; detail: string }
  | { state: 'unauthenticated'; detail: string; loginCommand: string }
  | { state: 'unknown'; detail: string };

export interface IAuthenticationStatus {
  check(): Promise<AuthStatus>;
}

export interface AgentProvider {
  readonly id: string;
  readonly displayName: string;
  readonly capabilities: ProviderCapabilities;
  readonly executor: IAgentExecutor;
  readonly discovery: IProviderDiscovery;
  readonly auth: IAuthenticationStatus;
  readonly sessions?: IAgentSessionManager;
  readonly interactive?: IInteractiveInput;
  dispose?(): Promise<void>;
}

export interface IProviderRegistry {
  get(id: string): AgentProvider;
  list(): AgentProvider[];
}
