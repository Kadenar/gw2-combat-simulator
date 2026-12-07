/** Healing and elixir casts prepare poison charges that survive a precast relic swap. */
import { timedEffectState } from '#gw2/platform/combat/effect-state.js';
import { gw2EffectExpiresAt } from '#gw2/platform/combat/effect-timing.js';
import { isInternalCooldownReady } from '#gw2/platform/combat/procs/registry.js';
import { skillForEvent } from '#gw2/platform/combat/query/runtime-query.js';
import { isGw2PlayerActorEvent } from '#gw2/platform/combat/state/event-ownership.js';
import { CONDITION } from '#gw2/platform/constants.js';
import { RELIC_IDS } from '#gw2/platform/equipment/relics/data.js';
import { announceRelic, defineRelic, playerOwnedRelicSource } from '#gw2/platform/equipment/relics/rules/shared.js';
import type { Gw2RelicContext, Gw2RelicState } from '#gw2/platform/equipment/relics/types.js';
import type { SimulationEvent } from '#gw2/platform/events/events.js';
import { addTimedStacks, consumeOldestStacks } from '#kernel/resources/timed-stacks.js';

// Charge pools belong to Vass and remain isolated by relic instance without extending shared state.
// Missing pools have never been prepared; empty pools report that their charges were exhausted.
const chargeExpiries = new WeakMap<Gw2RelicState, number[]>();

export const vass = defineRelic({
  createState: () => ({ readyAt: -Infinity }),
  damagePayload: emitPoison,
  observeEffects: (state, at) => {
    const charges = chargeExpiries.get(state);
    return charges
      ? [
          timedEffectState(
            'relic-vass',
            charges.filter((expiresAt) => expiresAt >= at).map((expiresAt) => ({ expiresAt, stacks: 1 })),
            25,
            { name: 'Relic of Vass' }
          )
        ]
      : [];
  },
  completed(ctx, state, event) {
    if (event.cancelled || !isGw2PlayerActorEvent(event)) return;

    if (event.precombat === true || ctx.relic?.id !== RELIC_IDS.VASS) return;

    const elixir = skillForEvent(ctx.helpers, event)?.skillFamily === 'Elixir';

    if (!elixir && event.skillType !== 'Heal') return;

    if (!elixir && !isInternalCooldownReady(event.at, state.readyAt)) return;

    // A healing elixir grants once and uses the elixir's unrestricted trigger.
    if (!elixir) state.readyAt = event.at + 10;

    prepareVass(ctx, state, event, 10, 3);
  },
  afterHit(ctx, state, event) {
    if (!isGw2PlayerActorEvent(event) || event.damageKind === 'condition' || event.offTarget) return;

    const charges = chargeExpiries.get(state);

    if (!charges) return;

    const spent = consumeOldestStacks(charges, 1, event.at);
    chargeExpiries.set(state, spent.expiries);

    if (spent.consumed) emitPoison(ctx, event);
  }
});

/** Explicit preparation and equipped triggers grant the same independently expiring charges. */
export function prepareVass(
  ctx: Gw2RelicContext,
  state: Gw2RelicState,
  event: SimulationEvent,
  duration: number,
  charges: number
): void {
  const expiresAt = gw2EffectExpiresAt(event.at, duration);
  const expiries = addTimedStacks(
    chargeExpiries.get(state) ?? [],
    charges,
    event.at,
    expiresAt - event.at,
    25
  ).expiries;
  chargeExpiries.set(state, expiries);
  announceRelic(ctx, event, 'Relic of Vass', { detail: `${expiries.length}/25 charges`, expiresAt });
}

/** Each spent charge applies one player-owned poison packet through normal condition resolution. */
function emitPoison(ctx: Gw2RelicContext, event: SimulationEvent): void {
  ctx.effects.emit({
    kind: 'packet',
    cause: event,
    event: {
      type: 'condition',
      at: event.at,
      ...playerOwnedRelicSource(RELIC_IDS.VASS),
      skillName: 'Relic of Vass',
      name: 'Relic of Vass - Poison',
      triggeredBy: event.skillName,
      condition: CONDITION.POISONED,
      stacks: 1,
      duration: 5
    }
  });
}
