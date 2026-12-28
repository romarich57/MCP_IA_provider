import type {
  AgentEvent,
  AgentProvider,
  AuthStatus,
  ProviderCapabilities,
  ProviderDetection,
  TurnRequest,
} from '../../../domain/ports/provider.ts';
import type { IProcessManager } from '../../../domain/ports/services.ts';
import { asString, readVersion, runCliTurn, type JsonRecord } from '../cli-turn.ts';
import { createClaudeTranslator } from './claude-events.ts';

/**
 * Pilote le binaire officiel `claude -p`, non modifié. L'utilisateur s'y connecte lui-même ;
 * aucun fichier d'identifiants n'est lu ici.
 */
export class ClaudeProvider implements AgentProvider {
  readonly id = 'claude';
  readonly displayName = 'Claude Code';
  readonly capabilities: ProviderCapabilities = {
    supportsSessionResume: true,
    supportsStreaming: true,
    supportsCancellation: true,
    supportsModelSelection: true,
    supportsReadOnlyMode: true,
    supportsAuthStatus: true,
    supportsInteractiveInput: false,
  };
  readonly executor = { runTurn: (request: TurnRequest): AsyncGenerator<AgentEvent> => this.runTurn(request) };
  readonly discovery = { detect: () => this.detect(), listModels: () => Promise.resolve([]) };
  readonly auth = { check: () => this.checkAuth() };

  constructor(
    private readonly processes: IProcessManager,
    private readonly executable: () => string,
  ) {}

  buildArgs(request: TurnRequest): string[] {
    const args = ['--print', '--output-format', 'stream-json', '--verbose', '--permission-prompts', 'none'];
    // Aucun serveur MCP (dont celui-ci), et aucun réglage du dépôt : un agent pourrait y avoir écrit un hook.
    args.push('--strict-mcp-config', '--setting-sources', 'user');
    if (request.readOnly) {
      args.push('--permission-mode', 'dontAsk', '--tools', 'Read,Glob,Grep');
    } else {
      // acceptEdits accepte seul certaines commandes (touch, mv…) : sans autorisation, l'outil est retiré.
      const denied = [
        'Task',
        'Agent',
        'Workflow',
        'CronCreate',
        'ScheduleWakeup',
        ...(request.allowCommands ? [] : ['Bash', 'PowerShell', 'Monitor']),
      ];
      args.push('--permission-mode', 'acceptEdits', '--disallowedTools', denied.join(','));
      if (request.allowCommands) args.push('--allowedTools', 'Bash');
    }
    if (request.model) args.push('--model', request.model);
    if (request.nativeSessionId) args.push('--resume', request.nativeSessionId);
    return args;
  }

  private runTurn(request: TurnRequest): AsyncGenerator<AgentEvent> {
    return runCliTurn(
      this.processes,
      {
        file: this.executable(),
        args: this.buildArgs(request),
        cwd: request.cwd,
        stdin: request.prompt,
        signal: request.signal,
        // Sans cela, un lancement depuis Claude Code hérite des variables de la session hôte.
        env: { CLAUDECODE: undefined, CLAUDE_CODE_ENTRYPOINT: undefined, CLAUDE_CODE_SESSION_ID: undefined },
      },
      createClaudeTranslator(),
    );
  }

  private async detect(): Promise<ProviderDetection> {
    const version = await readVersion(this.processes, this.executable());
    return { installed: version !== null, version, location: version ? this.executable() : null, detail: null };
  }

  private async checkAuth(): Promise<AuthStatus> {
    try {
      const result = await this.processes.run({ file: this.executable(), args: ['auth', 'status', '--json'], timeoutMs: 20_000 });
      const status = JSON.parse(result.stdout) as JsonRecord;
      if (status.loggedIn === true)
        return { state: 'authenticated', detail: `Connecté (${asString(status.authMethod) ?? 'méthode inconnue'})` };
      return { state: 'unauthenticated', detail: 'Non connecté', loginCommand: 'claude auth login' };
    } catch {
      return { state: 'unknown', detail: 'claude auth status est indisponible' };
    }
  }
}
