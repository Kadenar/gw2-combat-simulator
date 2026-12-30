import { FOOD_DATA, UTILITY_DATA } from '../equipment/index.js';
import type { Gw2AttributeSeed, Gw2CommonAttributeResult, Gw2SeedAttributeConversion, Gw2Stats } from './types.js';

/** Food, utilities, and permanent reinforcement share conversion inputs without converting each other's bonuses. */
export function equipmentAttributeConversions(utility = '', food = ''): readonly Gw2SeedAttributeConversion[] {
  const conversions: Gw2SeedAttributeConversion[] = Object.hasOwn(UTILITY_DATA, utility)
    ? UTILITY_DATA[utility as keyof typeof UTILITY_DATA].map(({ from, to, percent }) => ({
        source: 'utility',
        from,
        to,
        multiplier: percent / 100,
        rounding: 'round'
      }))
    : [];
  const foodPercent = FOOD_DATA[food]?.allAttributesPercent;

  if (foodPercent)
    for (const attribute of Object.values(ATTRIBUTE_NAMES))
      conversions.push({
        source: 'food',
        from: attribute,
        to: attribute,
        multiplier: foodPercent / 100,
        rounding: 'round'
      });

  conversions.push({
    source: 'reinforcedArmor',
    from: 'Vitality',
    to: 'Vitality',
    multiplier: 0.05,
    rounding: 'round'
  });
  return conversions;
}

export const ATTRIBUTE_NAMES = Object.freeze({
  power: 'Power',
  precision: 'Precision',
  toughness: 'Toughness',
  vitality: 'Vitality',
  ferocity: 'Ferocity',
  conditionDamage: 'Condition Damage',
  expertise: 'Expertise',
  concentration: 'Concentration',
  healingPower: 'Healing Power'
} as const);

/** Derive display-name lookup from the canonical stat names so preview rows cannot invent stat keys. */
export const ATTRIBUTE_KEYS = Object.freeze(
  Object.fromEntries(Object.entries(ATTRIBUTE_NAMES).map(([key, name]) => [name, key])) as {
    readonly [Key in keyof typeof ATTRIBUTE_NAMES as (typeof ATTRIBUTE_NAMES)[Key]]: Key;
  }
);

/** Condition duration labels share one canonical condition lookup, including the display name for Poisoned. */
export const CONDITION_DURATION_KEYS = Object.freeze({
  'Burning Duration': 'Burning',
  'Bleeding Duration': 'Bleeding',
  'Torment Duration': 'Torment',
  'Confusion Duration': 'Confusion',
  'Poison Duration': 'Poisoned'
});

/** Preserve the common calculator's eligibility and source breakdown before adding profession contributions. */
export function attributeSeedFromCommon(common: Gw2CommonAttributeResult): Gw2AttributeSeed {
  const value = (name: string) => common.attributes[name]?.final ?? 0;
  const duration = (name: string) => value(name) - (common.attributes[name]?.sigils ?? 0);
  const commonTotals: Gw2Stats = {
    ...Object.fromEntries(Object.entries(ATTRIBUTE_NAMES).map(([key, name]) => [key, value(name)])),
    boonDurationBonus: Math.max(0, duration('Boon Duration') - value('Concentration') / 15),
    conditionDurationBonus: Math.max(0, duration('Condition Duration') - value('Expertise') / 15),
    conditionDurationBonuses: Object.fromEntries(
      Object.entries(CONDITION_DURATION_KEYS).map(([name, condition]) => [condition, duration(name)])
    ),
    boonDurationBonuses: Object.fromEntries(
      ['Quickness', 'Might', 'Fury'].map((name) => [name.toLowerCase(), duration(name + ' Duration')])
    )
  };
  return {
    commonTotals,
    conversionPool: { ...common.commonContext.conversionPool },
    conversions: common.commonContext.conversions,
    sources: structuredClone(common.attributes)
  };
}
