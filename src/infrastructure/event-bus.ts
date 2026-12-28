import type { DomainEvent, StoredEvent } from '../domain/model/domain-event.ts';
import type { IEventRepository } from '../domain/ports/repositories.ts';
import type { IClock, IEventBus, ILogger } from '../domain/ports/services.ts';

/** Enregistre chaque événement avant de le diffuser, pour permettre la reprise du flux SSE. */
export class PersistentEventBus implements IEventBus {
  private readonly listeners = new Set<(event: StoredEvent) => void>();

  constructor(
    private readonly events: IEventRepository,
    private readonly clock: IClock,
    private readonly logger: ILogger,
  ) {}

  publish(event: DomainEvent): void {
    const stored = this.events.append(event, this.clock.now());
    for (const listener of this.listeners) {
      try {
        listener(stored);
      } catch (error) {
        this.logger.error('Un abonné du bus a échoué', { error: String(error) });
      }
    }
  }

  subscribe(listener: (event: StoredEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
