import {
  conditionDurationFractionFromExpertise,
  criticalChanceFractionFromPrecision,
  criticalDamageMultiplierFromFerocity
} from '@kadenar/gw2-build-calculator/attributes';
import type { Gw2ResolvedStats, Gw2Stats } from '@kadenar/gw2-build-calculator/attributes';

import { CONDITION } from '#gw2/platform/constants.js';
import { boundedNumber, clamp } from '#kernel/core/numeric.js';

// Stateless GW2 strike and condition damage formulas, plus the precision, ferocity, and expertise percentage
// conversions shared by build attribute assembly and timestamp-aware runtime resolution.

/** Standard benchmark armor shared by damage formulas and build defaults. */
export const STANDARD_TARGET_ARMOR = 2597;

// GW2 strike damage formula before critical hits and outgoing modifiers.
/** Calculates pre-critical strike damage from coefficient, weapon strength, power, and armor. */
export function strikeDamage(
  coefficient: number,
  weaponStrength: number,
  power: number,
  armor = STANDARD_TARGET_ARMOR
): number {
  return (coefficient * weaponStrength * power) / armor;
}

/** Keeps critical chance as a fraction and critical damage as a factor through strike resolution. */
export function expectedCritMultiplier(chance: number, damage: number): number {
  return 1 + Math.min(chance, 1) * (damage - 1);
}

/** Converts precision to a clamped critical-hit chance fraction. */
export function criticalChance(precision: number): number {
  // Fraction-form API used by the resolver. Precision below the level-80
  // baseline is clamped rather than producing a negative chance.
  return boundedNumber(criticalChanceFractionFromPrecision(precision), 0, 0, 1);
}

/** Converts ferocity to a critical-damage multiplier. */
export function criticalDamageMultiplier(ferocity: number): number {
  // Returns a factor (1.5 means 150%).
  return criticalDamageMultiplierFromFerocity(Math.max(0, ferocity));
}

// Values are damage per stack-second: base + scaling * Condition Damage.
// Confusion's activation terms are exposed for resolvers that model target
// actions separately from its passive tick.
export const CONDITION_FORMULAS = Object.freeze({
  Bleeding: Object.freeze({ base: 22, scaling: 0.06 }),
  Burning: Object.freeze({ base: 131, scaling: 0.155 }),
  Confusion: Object.freeze({ base: 18.25, scaling: 0.05, activationBase: 16.24, activationScaling: 0.0325 }),
  Poisoned: Object.freeze({ base: 33.5, scaling: 0.06 }),
  Torment: Object.freeze({ base: 22, scaling: 0.06, stationaryBase: 31.8, stationaryScaling: 0.09 })
});

const CONDITION_FORMULA_LOOKUP: Readonly<Record<string, ConditionFormula>> = CONDITION_FORMULAS;

/**
 * Returns one stack's one-second tick before duration and damage modifiers.
 * Torment defaults to its stationary-target formula; pass stationary: false
 * for the moving-target formula.
 */
export function conditionTickDamage(
  condition: string,
  conditionDamage = 0,
  options: { readonly stationary?: boolean } = {}
): number {
  const formula = CONDITION_FORMULA_LOOKUP[condition];

  if (!formula) return 0;

  if (condition === CONDITION.TORMENT && options.stationary !== false) {
    return (formula.stationaryBase || 0) + (formula.stationaryScaling || 0) * Math.max(0, conditionDamage);
  }

  return formula.base + formula.scaling * Math.max(0, conditionDamage);
}

interface ConditionFormula {
  readonly base: number;
  readonly scaling: number;
  readonly stationaryBase?: number;
  readonly stationaryScaling?: number;
}

/** Calculates the capped duration multiplier for a condition. */
export function gw2ConditionDurationMultiplier(
  condition: string,
  stats: Gw2ResolvedStats | Gw2Stats,
  extraBonus = 0
): number {
  const bonus =
    conditionDurationFractionFromExpertise(stats.expertise || 0) +
    (stats.conditionDurationBonus || 0) / 100 +
    (stats.conditionDurationBonuses?.[condition] || 0) / 100 +
    (extraBonus || 0);
  // This helper models duration extensions only and enforces GW2's +100% cap.
  return clamp(1 + bonus, 1, 2);
}
