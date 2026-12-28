import type { DomainEvent, StoredEvent } from '../model/domain-event.ts';

export interface IClock {
  now(): number;
}

export interface IEventBus {
  publish(event: DomainEvent): void;
  subscribe(listener: (event: StoredEvent) => void): () => void;
}

export interface CommandSpec {
  file: string;
  args: readonly string[];
  cwd?: string;
  env?: Record<string, string | undefined>;
  stdin?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface CommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface RunningProcess {
  readonly pid: number;
  readonly lines: AsyncIterable<string>;
  readonly exit: Promise<{ code: number | null; stderr: string }>;
  kill(): Promise<void>;
}

export interface IProcessManager {
  /** Exécute jusqu'au bout. `stdout` et `stderr` sont bornés. */
  run(spec: CommandSpec): Promise<CommandResult>;
  start(spec: CommandSpec): Promise<RunningProcess>;
  /** Arrête un processus laissé par un daemon précédent, si c'est bien lui. */
  killOrphan(pid: number, marker: string): Promise<boolean>;
  managedPids(): number[];
  killAll(): Promise<void>;
}

export interface ILogger {
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
}
