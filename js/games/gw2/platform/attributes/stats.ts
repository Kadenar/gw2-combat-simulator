import type { Gw2ResolvedStats, Gw2Stats } from '@kadenar/gw2-build-calculator/attributes';

import { attributeSeed } from '#gw2/platform/attributes/inputs.js';
import type { Gw2Config } from '#gw2/platform/simulation/config.js';

/** Overlays one-based weapon-set attributes on the base simulation stats. */
export function gw2StatsForWeaponSet(config: Gw2Config, weaponSet = config.startingWeaponSet): Gw2Stats {
  return attributeSeed(config, weaponSet).commonTotals;
}

/** Resolves the unprocessed weapon-set seed; the attribute evaluator owns boon grants. */
export function gw2StaticAttributes(config: Gw2Config, weaponSet = config.startingWeaponSet): Gw2ResolvedStats {
  const stats = gw2StatsForWeaponSet(config, weaponSet);
  return {
    criticalChanceBonus: stats.criticalChanceBonus ?? 0,
    uncappedBoonDurationBonus: stats.uncappedBoonDurationBonus ?? 0,
    power: stats.power || 0,
    precision: stats.precision || 0,
    toughness: stats.toughness || 0,
    vitality: stats.vitality || 0,
    ferocity: stats.ferocity || 0,
    conditionDamage: stats.conditionDamage || 0,
    expertise: stats.expertise || 0,
    concentration: stats.concentration || 0,
    healingPower: stats.healingPower || 0,
    boonDurationBonus: stats.boonDurationBonus || 0,
    boonDurationBonuses: { ...(stats.boonDurationBonuses || {}) },
    conditionDurationBonus: stats.conditionDurationBonus || 0,
    conditionDurationBonuses: { ...(stats.conditionDurationBonuses || {}) }
  };
}
