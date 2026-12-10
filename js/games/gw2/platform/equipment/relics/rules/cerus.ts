/** Completed elite skills summon the eye even during preparation; its cooldown and hits keep their original times. */
import { isInternalCooldownReady } from '#gw2/platform/combat/procs/registry.js';
import { isGw2PlayerActorEvent } from '#gw2/platform/combat/state/event-ownership.js';
import { RELIC_DATA, RELIC_IDS } from '#gw2/platform/equipment/relics/data.js';
import { defineRelic, playerOwnedRelicSource } from '#gw2/platform/equipment/relics/rules/shared.js';
import type { Gw2RelicContext } from '#gw2/platform/equipment/relics/types.js';
import type { SimulationEvent } from '#gw2/platform/events/events.js';

export const cerus = defineRelic({
  createState: () => ({ readyAt: -Infinity }),
  damagePayload: (ctx, event) => summonEye(ctx, event),
  completed(ctx, state, event) {
    if (
      event.skillType !== 'Elite' ||
      event.cancelled ||
      !isGw2PlayerActorEvent(event) ||
      !isInternalCooldownReady(event.at, state.readyAt)
    )
      return;

    state.readyAt = event.at + RELIC_DATA.Cerus.cooldown;
    summonEye(ctx, event);
  }
});

/**
 * A precast eye was summoned `elapsed` seconds before the cursor with Cerus equipped. It keeps only its later strikes,
 * so the player can swap to the combat relic while the eye continues to hit.
 */
export function prepareCerus(ctx: Gw2RelicContext, event: SimulationEvent, elapsed: number): void {
  summonEye(ctx, event, Math.max(0, Math.round(elapsed * 1000)));
}

/** Full overlap assumes the target remains in the eye; boonless targets cannot produce corruption conditions. */
function summonEye(ctx: Gw2RelicContext, event: SimulationEvent, elapsedMs = 0): void {
  // Repeated hits about 720ms apart. Full overlap reaches ten hits even with Quickness active.
  // Later contact can reduce landed hits; the simulator does not model the beam's position or facing.
  const totalHits = 10;
  const firstHitDelay = 0.96;
  const interval = 0.72;
  const name = 'Relic of Cerus';
  const attribution = {
    ...playerOwnedRelicSource(RELIC_IDS.CERUS),
    activationId: event.activationId,
    skillName: name,
    triggeredBy: event.skillName
  };
  const proc = ctx.effects.emit({
    receipt: true,
    kind: 'announcement',
    log: true,
    cause: event,
    attribution,
    announcement: { type: 'relic', name, at: event.at, sourceSkill: event.skillName }
  });
  const summonedAt = event.at - elapsedMs / 1000;
  for (let hitIndex = 1; hitIndex <= totalHits; hitIndex++) {
    // Strikes that landed before a precast eye's cursor are gone; whole milliseconds keep the boundary inclusive.
    if (Math.round((firstHitDelay + (hitIndex - 1) * interval) * 1000) < elapsedMs) continue;

    ctx.effects.emit({
      kind: 'packet',
      cause: proc,
      event: {
        ...attribution,
        type: 'damage',
        at: summonedAt + firstHitDelay + (hitIndex - 1) * interval,
        name,
        coefficient: 1,
        hits: 1,
        hitIndex,
        totalHits,
        skillWeapon: 'Unequipped',
        canCrit: true
      }
    });
  }
}
