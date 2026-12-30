/** Eagle relic rules. */
import { isGw2PlayerModifierOwnedEvent } from '#gw2/platform/combat/state/event-ownership.js';
import { remainingTargetHealthBelow } from '#gw2/platform/combat/state/target-health.js';
import { defineRelic } from '#gw2/platform/equipment/relics/rules/shared.js';

export const eagle = defineRelic({
  strikeMultiplier(ctx, _state, event) {
    if (!isGw2PlayerModifierOwnedEvent(event)) return 1;

    // Activates once remaining health, including missing starting health, is strictly below half.
    return remainingTargetHealthBelow(ctx.config, ctx, 0.5) ? 1.1 : 1;
  }
});
