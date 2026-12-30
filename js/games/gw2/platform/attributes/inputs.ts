import {
  ATTRIBUTE_NAMES,
  equipmentAttributeConversions,
  type Gw2AttributeInputs,
  type Gw2AttributeSeed,
  type Gw2Stats
} from '@kadenar/gw2-build-calculator/attributes';

import type { Gw2Config } from '#gw2/platform/simulation/config.js';

/**
 * Direct callers explicitly author base stats, all eligible for ordinary conversions; calculated totals are not inputs.
 * Tests use distinct base and alternate seeds to exercise the same weapon-set input contract as equipment builds.
 */
export function baseAttributeInputs(base: Gw2Stats = {}, alternate: Gw2Stats = base): Gw2AttributeInputs {
  const seed = (stats: Gw2Stats): Gw2AttributeSeed => {
    const commonTotals = {
      power: 1000,
      precision: 1000,
      toughness: 1000,
      vitality: 1000,
      ferocity: 0,
      conditionDamage: 0,
      expertise: 0,
      concentration: 0,
      healingPower: 0,
      ...stats
    };
    const conversionPool = Object.fromEntries(
      Object.entries(ATTRIBUTE_NAMES).map(([key, name]) => [name, commonTotals[key as keyof typeof ATTRIBUTE_NAMES]])
    );
    return { commonTotals, conversionPool, conversions: equipmentAttributeConversions(), sources: {} };
  };

  const inputs = { weaponSets: [seed(base), seed(alternate)] as const };
  validateAttributeInputs(inputs);
  return inputs;
}

const BASE_INPUTS = baseAttributeInputs();
const validatedInputs = new WeakSet();

/** Reject ambiguous or malformed sources before queries can silently lose conversion inputs. */
export function validateAttributeInputs(value: unknown): asserts value is Gw2AttributeInputs {
  const inputs = value as { weaponSets?: unknown[] } | null;

  if (!inputs || !Array.isArray(inputs.weaponSets) || inputs.weaponSets.length !== 2)
    throw new TypeError('Attribute inputs require exactly two weapon-set seeds.');

  for (const candidate of inputs.weaponSets) {
    const seed = candidate as Partial<Gw2AttributeSeed> | null;

    if (!seed?.commonTotals || !seed.conversionPool || !seed.sources || !Array.isArray(seed.conversions))
      throw new TypeError(
        'Attribute seed requires common totals, conversion pool, conversion declarations, and sources.'
      );

    for (const conversion of seed.conversions) {
      if (
        !conversion ||
        !['food', 'utility', 'reinforcedArmor'].includes(conversion.source) ||
        !Object.values(ATTRIBUTE_NAMES).includes(conversion.from) ||
        !Object.values(ATTRIBUTE_NAMES).includes(conversion.to) ||
        !Number.isFinite(conversion.multiplier) ||
        !['round', 'floor', 'none'].includes(conversion.rounding)
      )
        throw new TypeError('Attribute seed requires valid conversion declarations.');
    }

    for (const [key, name] of Object.entries(ATTRIBUTE_NAMES)) {
      if (
        !Number.isFinite(seed.commonTotals[key as keyof typeof ATTRIBUTE_NAMES]) ||
        !Number.isFinite(seed.conversionPool[name])
      )
        throw new TypeError(`Attribute seed requires finite ${name} totals and conversion inputs.`);
    }

    for (const values of [seed.commonTotals, seed.conversionPool])
      for (const value of Object.values(values) as unknown[])
        if (
          typeof value === 'number'
            ? !Number.isFinite(value)
            : !value || typeof value !== 'object' || Object.values(value).some((entry) => !Number.isFinite(entry))
        )
          throw new TypeError('Attribute inputs must contain finite numeric values.');
    for (const source of Object.values(seed.sources) as unknown[])
      if (
        !source ||
        typeof source !== 'object' ||
        Array.isArray(source) ||
        Object.values(source).some((value) => typeof value !== 'number' || !Number.isFinite(value)) ||
        ['final', 'base', 'gear', 'runes', 'food', 'utility', 'jadeBotCore', 'traits', 'sigils', 'infusions'].some(
          (key) => !Number.isFinite((source as Record<string, unknown>)[key])
        )
      )
        throw new TypeError('Attribute sources must contain finite numeric breakdowns.');
  }
}

/** The absence of authored equipment means a naked level-80 character, never precomputed profession stats. */
export function attributeSeed(config: Gw2Config, weaponSet = config.startingWeaponSet): Gw2AttributeSeed {
  const inputs = config.attributeInputs ?? BASE_INPUTS;

  if (!validatedInputs.has(inputs)) {
    validateAttributeInputs(inputs);
    validatedInputs.add(inputs);
  }

  return inputs.weaponSets[Number(weaponSet) === 2 ? 1 : 0];
}
