import { appendFileSync, existsSync, renameSync, statSync } from 'node:fs';
import type { ILogger } from '../domain/ports/services.ts';
import { redact } from '../domain/model/redact.ts';

const MAX_BYTES = 5 * 1024 * 1024;

/** Journal JSON Lines avec rotation. N'écrit jamais sur stdout, réservé au protocole MCP. */
export class FileLogger implements ILogger {
  constructor(private readonly path: string) {}

  info(message: string, data?: Record<string, unknown>): void {
    this.write('info', message, data);
  }

  warn(message: string, data?: Record<string, unknown>): void {
    this.write('warn', message, data);
  }

  error(message: string, data?: Record<string, unknown>): void {
    this.write('error', message, data);
  }

  private write(level: string, message: string, data?: Record<string, unknown>): void {
    try {
      if (existsSync(this.path) && statSync(this.path).size > MAX_BYTES) renameSync(this.path, `${this.path}.1`);
      const line = JSON.stringify({ at: new Date().toISOString(), level, message, ...data });
      appendFileSync(this.path, `${redact(line)}\n`, { mode: 0o600 });
    } catch {
      // Un disque plein ne doit pas arrêter l'orchestration.
    }
  }
}

export class NullLogger implements ILogger {
  info(): void {}
  warn(): void {}
  error(): void {}
}
