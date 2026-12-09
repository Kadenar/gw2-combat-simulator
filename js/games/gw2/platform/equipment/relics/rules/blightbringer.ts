/** Blightbringer relic rules. */
import { isInternalCooldownReady } from '#gw2/platform/combat/procs/registry.js';
import { isGw2PlayerActorEvent } from '#gw2/platform/combat/state/event-ownership.js';
import { CONDITION } from '#gw2/platform/constants.js';
import { RELIC_IDS } from '#gw2/platform/equipment/relics/data.js';
import { announceRelic, defineRelic, playerOwnedRelicSource } from '#gw2/platform/equipment/relics/rules/shared.js';
import type { Gw2RelicContext } from '#gw2/platform/equipment/relics/types.js';
import type { SimulationEvent } from '#gw2/platform/events/events.js';
import { advanceCounter } from '#kernel/resources/counters.js';

// Poison pulses build five stacks; the next application releases the payload without waiting on the buildup gate.
const REQUIRED_APPLICATIONS = 6;

export const blightbringer = defineRelic({
  damagePayload: emitDamagePayload,
  createState: () => ({
    readyAt: 0,
    count: 0,
    stackReadyAt: 0,
    trackedApplications: new Set<string>()
  }),
  condition(ctx, state, application, helpers) {
    if (
      application.condition !== CONDITION.POISONED ||
      !isGw2PlayerActorEvent(application) ||
      helpers.conditionStackIndex !== 1
    ) {
      return;
    }

    // A skill's base and bonus stacks share an application; later pulses carry a different timestamp.
    const key = `${application.sourceId}:${application.activationId}:${application.at}`;

    if (state.trackedApplications?.has(key)) return;

    state.trackedApplications?.add(key);

    // Poison applied during the payload cooldown cannot build progress toward the next proc.
    if (!isInternalCooldownReady(application.at, state.readyAt)) return;

    // The buildup gate does not delay an already armed payload. Later pulses of the same cast remain eligible.
    if ((state.count || 0) < REQUIRED_APPLICATIONS - 1) {
      if (!isInternalCooldownReady(application.at, state.stackReadyAt)) return;

      // Buildup blocks through the 240 ms tick and resumes at the next 40 ms tick.
      state.stackReadyAt = application.at + 0.24;
    }

    const progress = advanceCounter(state.count || 0, 1, REQUIRED_APPLICATIONS, 'cap');
    state.count = progress.value;

    if (!progress.reached) {
      return;
    }

    state.count = 0;
    state.readyAt = application.at + 8;
    emitDamagePayload(ctx, application);
  }
});

/** One occurrence shares its payload with simulation after activation checks have succeeded. */
function emitDamagePayload(ctx: Gw2RelicContext, application: SimulationEvent): void {
  announceRelic(ctx, application, 'Relic of Blightbringer');
  for (const [condition, stacks, duration] of [
    [CONDITION.POISONED, 3, 10],
    [CONDITION.CRIPPLED, 1, 5],
    [CONDITION.WEAKNESS, 1, 5]
  ] as const) {
    ctx.effects.emit({
      kind: 'packet',
      settlement: 'reaction',
      event: {
        type: 'condition',
        at: application.at,
        name: `Relic of Blightbringer - ${condition}`,
        skillName: 'Relic of Blightbringer',
        condition,
        duration,
        stacks,
        ...playerOwnedRelicSource(RELIC_IDS.BLIGHTBRINGER)
      }
    });
  }
}
