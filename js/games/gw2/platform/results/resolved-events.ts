import type { MutablePacket } from '#gw2/platform/events/events.js';
import type { Gw2ResolverEvent } from '#gw2/platform/events/resolver-event.js';
import { cloneData } from '#kernel/core/clone.js';

/** Clip detached application observations without changing the resolver's natural lifetimes or settlement state. */
export function projectResolvedEvents(events: readonly Gw2ResolverEvent[], end: number): Gw2ResolverEvent[] {
  // cloneData already returns detached copies; clip lifetime fields in place without a second array or object spread.
  const projected = cloneData(events) as Gw2ResolverEvent[];
  for (let index = 0; index < projected.length; index += 1) {
    const event = projected[index]!;

    if (typeof event.naturalExpiresAt !== 'number') continue;

    const expiresAt = Math.min(
      end,
      event.naturalExpiresAt,
      typeof event.removedAt === 'number' ? event.removedAt : end
    );
    const mutable: MutablePacket<Gw2ResolverEvent> = event;
    mutable.expiresAt = expiresAt;
    mutable.activeDuration = Math.max(0, expiresAt - event.at);
  }

  return projected;
}
