import type {
  AgentEvent,
  AgentProvider,
  AuthStatus,
  NativeSessionStatus,
  ProviderCapabilities,
  ProviderDetection,
  TurnRequest,
} from '../../../domain/ports/provider.ts';
import type { IProcessManager } from '../../../domain/ports/services.ts';
import { readVersion } from '../cli-turn.ts';
import type { OpenCodeServer, OpenCodeSettings } from './opencode-server.ts';
import { runOpenCodeTurn } from './opencode-turn.ts';

/** Pilote OpenCode par son serveur HTTP. Les accès aux modèles restent dans sa configuration. */
export class OpenCodeProvider implements AgentProvider {
  readonly id = 'opencode';
  readonly displayName = 'OpenCode';
  readonly capabilities: ProviderCapabilities = {
    supportsSessionResume: true,
    supportsStreaming: true,
    supportsCancellation: true,
    supportsModelSelection: true,
    supportsReadOnlyMode: true,
    supportsAuthStatus: true,
    supportsInteractiveInput: true,
  };
  readonly executor = { runTurn: (request: TurnRequest): AsyncGenerator<AgentEvent> => this.runTurn(request) };
  readonly discovery = { detect: () => this.detect(), listModels: async () => (await (await this.server.client()).models()).models };
  readonly auth = { check: () => this.checkAuth() };
  readonly sessions = {
    status: async (id: string, cwd: string): Promise<NativeSessionStatus> => (await this.server.client()).status(id, cwd),
    abort: async (id: string, cwd: string): Promise<void> => (await this.server.client()).abort(id, cwd),
  };
  readonly interactive = {
    answer: async (requestId: string, answer: string, cwd: string): Promise<void> =>
      (await this.server.client()).answerQuestion(requestId, answer, cwd),
  };

  constructor(
    private readonly processes: IProcessManager,
    private readonly server: OpenCodeServer,
    private readonly settings: () => OpenCodeSettings,
  ) {}

  dispose(): Promise<void> {
    return this.server.stop();
  }

  private async *runTurn(request: TurnRequest): AsyncGenerator<AgentEvent> {
    yield* runOpenCodeTurn(await this.server.client(), request);
  }

  private async detect(): Promise<ProviderDetection> {
    const { url, executable } = this.settings();
    if (url) {
      const version = await (await this.server.client()).health().catch(() => null);
      return {
        installed: version !== null,
        version,
        location: url,
        detail: version ? 'Serveur externe' : 'Le serveur configuré ne répond pas',
      };
    }
    const version = await readVersion(this.processes, executable);
    return {
      installed: version !== null,
      version,
      location: version ? executable : null,
      detail: version ? 'Serveur démarré à la demande' : null,
    };
  }

  private async checkAuth(): Promise<AuthStatus> {
    try {
      const { providers } = await (await this.server.client()).models();
      if (providers.length > 0) return { state: 'authenticated', detail: `Accès configurés : ${providers.slice(0, 6).join(', ')}` };
      return { state: 'unauthenticated', detail: 'Aucun accès à un modèle', loginCommand: 'opencode auth login' };
    } catch {
      return { state: 'unknown', detail: 'OpenCode Serve ne répond pas' };
    }
  }
}
