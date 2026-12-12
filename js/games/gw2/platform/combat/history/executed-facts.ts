import type { Gw2ResolverEvent } from '#gw2/platform/events/resolver-event.js';

/** Queries observe executed gameplay in every output mode without acquiring its recording capability. */
export interface ExecutedFactsReader {
  read(): readonly Readonly<Gw2ResolverEvent>[];
  actionFor(activationId: unknown): Readonly<Gw2ResolverEvent> | undefined;
}

/** Delivery and registered mechanic handlers record facts through the store's explicit mutation boundary. */
export interface ExecutedFactsWriter {
  record(event: Gw2ResolverEvent): void;
  updateAction(activationId: unknown, update: Pick<Gw2ResolverEvent, 'endsAt' | 'interrupted'>): void;
  interruptAction(activationId: unknown, at: number): void;
}

/** The store owns the shared history; composition grants readers and writers independently. */
export function createExecutedFacts(events: Gw2ResolverEvent[]) {
  // Index first recorded action per activationId for O(1) lifecycle updates and combo cast-start lookups.
  const actionsByActivationId = new Map<unknown, Gw2ResolverEvent>();
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]!;

    if (event.type === 'action' && !actionsByActivationId.has(event.activationId))
      actionsByActivationId.set(event.activationId, event);
  }

  const reader: ExecutedFactsReader = Object.freeze({
    read: (): readonly Readonly<Gw2ResolverEvent>[] => events,
    actionFor: (activationId: unknown): Readonly<Gw2ResolverEvent> | undefined =>
      actionsByActivationId.get(activationId)
  });
  const writer: ExecutedFactsWriter = Object.freeze({
    record(event: Gw2ResolverEvent): void {
      events.push(event);

      if (event.type === 'action' && !actionsByActivationId.has(event.activationId))
        actionsByActivationId.set(event.activationId, event);
    },
    // Apply lifecycle facts to the owning history without requiring optional report collections.
    updateAction(activationId: unknown, update: Pick<Gw2ResolverEvent, 'endsAt' | 'interrupted'>): void {
      const action = actionsByActivationId.get(activationId);

      if (action) Object.assign(action, { endsAt: update.endsAt, interrupted: update.interrupted });
    },
    interruptAction(activationId: unknown, at: number): void {
      const action = actionsByActivationId.get(activationId);

      if (action && Number(action.fullEndsAt || action.endsAt || 0) > at)
        Object.assign(action, { endsAt: at, interrupted: true });
    }
  });
  return Object.freeze({ reader, writer });
}
