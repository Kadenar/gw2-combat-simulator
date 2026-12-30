import type { Gw2AttributeContributions, Gw2Stats } from '@kadenar/gw2-build-calculator/attributes';

import type { Gw2AttributeContext, Gw2AttributeLoadout } from '#gw2/platform/attributes/types.js';
import type { Gw2CombatObservationContext } from '#gw2/platform/combat/modifiers.js';
import { boonActive } from '#gw2/platform/combat/query/runtime-query.js';
import { isGw2PlayerModifierOwnedEvent } from '#gw2/platform/combat/state/event-ownership.js';
import { BOON } from '#gw2/platform/constants.js';
import { gw2ConfiguredWeaponSet } from '#gw2/platform/equipment/weapons/loadout.js';
import type { ProfessionBalanceContext } from '#gw2/platform/profession-definition/balance-context.js';

/** Live boon reads share prototype accessors rather than allocating nine descriptors for every sample. */
class AttributeAssumptions {
  readonly [key: string]: unknown;
  constructor(private readonly context: Gw2CombatObservationContext) {}
  get fury() {
    return boonActive(this.context, BOON.FURY);
  }
  get quickness() {
    return boonActive(this.context, BOON.QUICKNESS);
  }
  get alacrity() {
    return boonActive(this.context, BOON.ALACRITY);
  }
  get regeneration() {
    return boonActive(this.context, BOON.REGENERATION);
  }
  get protection() {
    return boonActive(this.context, BOON.PROTECTION);
  }
  get resolution() {
    return boonActive(this.context, BOON.RESOLUTION);
  }
  get swiftness() {
    return boonActive(this.context, BOON.SWIFTNESS);
  }
  get vigor() {
    return boonActive(this.context, BOON.VIGOR);
  }
  get aegis() {
    return boonActive(this.context, BOON.AEGIS);
  }
}

/** Build and live queries supply the same read-only facts; declaration arithmetic never depends on preapplied totals. */
export function attributeContext(
  context: Gw2CombatObservationContext,
  balanceContext: ProfessionBalanceContext,
  loadout?: Gw2AttributeLoadout
): Gw2AttributeContext {
  const config = context.config ?? {};
  return {
    ...context,
    balanceContext,
    catalog: balanceContext.catalog,
    weaponSet: context.runtime?.activeWeaponSet ?? config.startingWeaponSet ?? 1,
    loadout: loadout ?? {
      weapons: gw2ConfiguredWeaponSet(config, 1),
      alternateWeapons: gw2ConfiguredWeaponSet(config, 2),
      assumptions: new AttributeAssumptions(context),
      selectedLegends: (config as { selectedLegends?: readonly string[] }).selectedLegends ?? [],
      merged: false
    }
  };
}

/** Condition replacements sample final Power only after relic and actor projection. */
export function applyFinalConditionAttributes(
  context: Gw2CombatObservationContext,
  initial: Gw2Stats,
  contributions: readonly Gw2AttributeContributions[]
): Gw2Stats {
  if (!isGw2PlayerModifierOwnedEvent(context.event)) return initial;

  let result = initial;
  for (const entry of contributions) {
    if (entry.finalCondition && entry.finalCondition.condition === context.event?.condition)
      result = { ...result, conditionDamage: (result.power ?? 0) * entry.finalCondition.powerMultiplier };
  }

  return result;
}
