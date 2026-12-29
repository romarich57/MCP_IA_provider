import type {
  AgentEvent,
  AgentProvider,
  AuthStatus,
  ProviderCapabilities,
  ProviderDetection,
  TurnRequest,
} from '../../../domain/ports/provider.ts';
import type { IProcessManager } from '../../../domain/ports/services.ts';
import { asRecord, asString, readVersion, runCliTurn } from '../cli-turn.ts';
import { createCodexTranslator } from './codex-events.ts';
import { windowsSandboxArgs } from './windows-sandbox.ts';

/** Reconnaît l'orchestrateur, installé par npm ou lancé depuis ses sources. */
const OWN_SERVER = /mcp-agent-orchestrator|presentation[\\/]+cli[\\/]+main\.js/;

/** Pilote le CLI officiel `codex exec`. La connexion reste gérée par `codex login`. */
export class CodexProvider implements AgentProvider {
  readonly id = 'codex';
  readonly displayName = 'Codex';
  readonly capabilities: ProviderCapabilities = {
    supportsSessionResume: true,
    supportsStreaming: true,
    supportsCancellation: true,
    supportsModelSelection: true,
    supportsReadOnlyMode: true,
    supportsAuthStatus: true,
    supportsInteractiveInput: false,
  };
  readonly executor = { runTurn: (request: TurnRequest) => this.runTurn(request) };
  readonly discovery = { detect: () => this.detect(), listModels: () => Promise.resolve([]) };
  readonly auth = { check: () => this.checkAuth() };

  constructor(
    private readonly processes: IProcessManager,
    private readonly executable: () => string,
  ) {}

  buildArgs(request: TurnRequest, disabledServers: readonly string[] = []): string[] {
    const args = ['exec', '--sandbox', request.readOnly ? 'read-only' : 'workspace-write', '--cd', request.cwd];
    // Personne ne peut répondre à une demande d'approbation : le bac à sable refuse au lieu d'attendre.
    args.push('--config', 'approval_policy="never"', ...windowsSandboxArgs());
    // Codex refuse cette option à la reprise : la session garde le choix fait à sa création.
    if (!request.nativeSessionId) args.push('--no-subagents');
    for (const name of disabledServers) args.push('--config', `mcp_servers.${name}.enabled=false`);
    if (request.model) args.push('--model', request.model);
    if (request.nativeSessionId) args.push('resume', '--json', request.nativeSessionId, '-');
    else args.push('--json', '-');
    return args;
  }

  private async *runTurn(request: TurnRequest): AsyncGenerator<AgentEvent> {
    const disabled = await this.ownServerNames();
    yield* runCliTurn(
      this.processes,
      { file: this.executable(), args: this.buildArgs(request, disabled), cwd: request.cwd, stdin: request.prompt, signal: request.signal },
      createCodexTranslator(),
    );
  }

  /** Noms sous lesquels cet orchestrateur est déclaré dans Codex, pour éviter la récursion. */
  private async ownServerNames(): Promise<string[]> {
    try {
      const result = await this.processes.run({ file: this.executable(), args: ['mcp', 'list', '--json'], timeoutMs: 15_000 });
      const servers = JSON.parse(result.stdout) as unknown;
      if (!Array.isArray(servers)) return [];
      return servers
        .filter((server) => OWN_SERVER.test(JSON.stringify(server)))
        .map((server) => asString(asRecord(server)?.name))
        .filter((name) => name !== null && /^[\w-]+$/.test(name)) as string[];
    } catch {
      return [];
    }
  }

  private async detect(): Promise<ProviderDetection> {
    const version = await readVersion(this.processes, this.executable());
    return { installed: version !== null, version, location: version ? this.executable() : null, detail: null };
  }

  private async checkAuth(): Promise<AuthStatus> {
    try {
      const result = await this.processes.run({ file: this.executable(), args: ['login', 'status'], timeoutMs: 20_000 });
      const lines = `${result.stdout}\n${result.stderr}`.split('\n');
      const detail = lines.find((line) => /logged in/i.test(line))?.trim() ?? '';
      if (process.env.CODEX_API_KEY) return { state: 'authenticated', detail: 'Clé API (CODEX_API_KEY)' };
      if (result.exitCode === 0) return { state: 'authenticated', detail: detail || 'Connecté' };
      return { state: 'unauthenticated', detail: detail || 'Non connecté', loginCommand: 'codex login' };
    } catch {
      return { state: 'unknown', detail: 'codex login status est indisponible' };
    }
  }
}
