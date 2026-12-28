import type { IEventBus } from '../../domain/ports/services.ts';

const MAX_LINES = 50;

/** Dernières actions de chaque agent, en mémoire. L'historique complet reste dans les événements. */
export class ProgressLog {
  private readonly lines = new Map<string, string[]>();

  constructor(bus: IEventBus) {
    bus.subscribe((event) => {
      if (event.type !== 'agent.progress') return;
      const lines = this.lines.get(event.agentId) ?? [];
      lines.push(event.text);
      this.lines.set(event.agentId, lines.slice(-MAX_LINES));
    });
  }

  get(agentId: string): readonly string[] {
    return this.lines.get(agentId) ?? [];
  }
}
