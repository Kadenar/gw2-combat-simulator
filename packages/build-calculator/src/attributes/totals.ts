/** Resolve all sources once so build pages and the simulator report the same final values. */
import { finalizeBuildAttributes } from './calculation.js';
import { resolveAttributeContributions } from './evaluation.js';
import { ATTRIBUTE_NAMES } from './inputs.js';
import type {
  Gw2AttributeContributions,
  Gw2AttributeMap,
  Gw2AttributeSeed,
  Gw2CommonAttributeResult
} from './types.js';

export function finalizeAttributes(
  common: Gw2CommonAttributeResult,
  seed: Gw2AttributeSeed,
  contributions: readonly Gw2AttributeContributions[],
  activeTraits: unknown
) {
  const resolved = resolveAttributeContributions(seed, contributions);
  return finalizeBuildAttributes(common, {
    attributeSeed: seed,
    activeTraits,
    reinforcedArmorStats: resolved.reinforcedArmorAttributes,
    traitStats: resolved.attributes,
    foodStats: resolved.foodAttributes,
    utilityStats: resolved.utilityAttributes,
    traitDurations: resolved.durations,
    // Reuse the evaluator's aggregate so build finalization shares its contribution semantics.
    traitCriticalChance: resolved.criticalChance
  });
}

const publishedAttributes = {
  ...ATTRIBUTE_NAMES,
  criticalChancePercent: 'Critical Chance',
  criticalDamagePercent: 'Critical Damage',
  boonDurationPercent: 'Boon Duration',
  conditionDurationPercent: 'Condition Duration'
};

export function attributeTotals(attributes: Gw2AttributeMap) {
  const totals = {} as Record<keyof typeof publishedAttributes, number>;
  for (const [key, name] of Object.entries(publishedAttributes)) {
    const value = attributes[name]?.final;

    if (!Number.isFinite(value)) throw new Error('Invalid attribute ' + name);

    totals[key as keyof typeof publishedAttributes] = value;
  }

  return totals;
}
