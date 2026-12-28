import { AppError } from '../../domain/model/app-error.ts';
import type { CommandResult, IProcessManager } from '../../domain/ports/services.ts';

/**
 * Options communes : les hooks du dépôt et la signature sont désactivés, car un agent peut avoir
 * écrit un hook dans son worktree.
 */
const SAFE_CONFIG = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'commit.gpgsign=false',
  '-c',
  'core.quotePath=false',
  '-c',
  'core.fsmonitor=false',
];
const IDENTITY = {
  GIT_AUTHOR_NAME: 'MCP Agent Orchestrator',
  GIT_AUTHOR_EMAIL: 'orchestrator@localhost',
  GIT_COMMITTER_NAME: 'MCP Agent Orchestrator',
  GIT_COMMITTER_EMAIL: 'orchestrator@localhost',
};

export class GitClient {
  constructor(private readonly processes: IProcessManager) {}

  async tryRun(cwd: string, args: readonly string[], options: { identity?: boolean } = {}): Promise<CommandResult> {
    return this.processes.run({
      file: 'git',
      args: [...SAFE_CONFIG, ...args],
      cwd,
      timeoutMs: 120_000,
      env: {
        GIT_TERMINAL_PROMPT: '0',
        GIT_DIR: undefined,
        GIT_WORK_TREE: undefined,
        GIT_INDEX_FILE: undefined,
        LC_ALL: 'C',
        ...(options.identity ? IDENTITY : {}),
      },
    });
  }

  async run(cwd: string, args: readonly string[], options: { identity?: boolean } = {}): Promise<string> {
    const result = await this.tryRun(cwd, args, options);
    if (result.exitCode !== 0) {
      const detail = (result.stderr || result.stdout).trim().slice(0, 1000);
      throw new AppError('GIT_ERROR', `git ${args[0] ?? ''} a échoué : ${detail || 'erreur inconnue'}`);
    }
    return result.stdout;
  }
}
