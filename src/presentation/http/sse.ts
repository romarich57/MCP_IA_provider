import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { StoredEvent } from '../../domain/model/domain-event.ts';
import type { Services } from '../../bootstrap/services.ts';

const REPLAY_LIMIT = 1000;
const HEARTBEAT_MS = 20_000;

/** Flux d'événements. Après une coupure, le navigateur envoie Last-Event-ID et reçoit ce qu'il a manqué. */
export function streamEvents(c: Context, { bus, events }: Pick<Services, 'bus' | 'events'>): Response {
  const last = Number(c.req.header('last-event-id') ?? c.req.query('since') ?? NaN);
  return streamSSE(c, async (stream) => {
    const pending: StoredEvent[] = [];
    let notify: (() => void) | null = null;
    const unsubscribe = bus.subscribe((event) => {
      pending.push(event);
      notify?.();
    });
    stream.onAbort(() => {
      unsubscribe();
      notify?.();
    });
    let sent = 0;
    const send = async (event: StoredEvent): Promise<void> => {
      if (event.seq <= sent) return;
      sent = event.seq;
      await stream.writeSSE({ id: String(event.seq), event: event.type, data: JSON.stringify(event) });
    };
    await stream.writeSSE({ event: 'ready', data: '{}' });
    if (Number.isInteger(last)) {
      const missed = events.since(last, REPLAY_LIMIT);
      // Trop de retard : la page recharge l'état complet au lieu de rejouer.
      if (missed.length === REPLAY_LIMIT) await stream.writeSSE({ event: 'reset', data: '{}' });
      for (const event of missed) await send(event);
    }
    while (!stream.aborted) {
      while (pending.length > 0) await send(pending.shift() as StoredEvent);
      const woke = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), HEARTBEAT_MS);
        notify = () => {
          clearTimeout(timer);
          resolve(true);
        };
      });
      notify = null;
      if (!woke && !stream.aborted) await stream.writeSSE({ event: 'ping', data: '{}' });
    }
  });
}
