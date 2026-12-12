import { resolveAttributeEffects } from '#gw2/platform/attributes/calculation.js';
import { ATTRIBUTE_KEYS } from '#gw2/platform/attributes/inputs.js';
import type { Gw2MutableStats, Gw2Stats } from '#gw2/platform/attributes/stats.js';
import type {
  Gw2AttributeContext,
  Gw2AttributeContributions,
  Gw2AttributeConversionInputs,
  Gw2AttributeEffect,
  Gw2AttributeLoadout,
  Gw2NumericAttributes
} from '#gw2/platform/attributes/types.js';
import { MIGHT_ATTRIBUTE_BONUS_PER_STACK } from '#gw2/platform/combat/boons.js';
import type { Gw2CombatObservationContext } from '#gw2/platform/combat/modifiers.js';
import { boonActive } from '#gw2/platform/combat/query/runtime-query.js';
import { isGw2PlayerModifierOwnedEvent } from '#gw2/platform/combat/state/event-ownership.js';
import { BOON, CONDITION } from '#gw2/platform/constants.js';
import { gw2ConfiguredWeaponSet } from '#gw2/platform/equipment/weapons/loadout.js';
import type { ProfessionBalanceContext } from '#gw2/platform/profession-definition/balance-context.js';

/** Compile one lookup from the canonical names so each live stat adjustment needs only Map.get. */
const ATTRIBUTE_KEY_LOOKUP = new Map<string, (typeof ATTRIBUTE_KEYS)[keyof typeof ATTRIBUTE_KEYS]>(
  Object.entries(ATTRIBUTE_KEYS)
);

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

/** Resolve every ordinary conversion against one immutable pool, independent of declaration order or live Might. */
export function resolveAttributeContributions(
  seed: Gw2AttributeConversionInputs,
  contributions: readonly Gw2AttributeContributions[]
) {
  const effects: Gw2AttributeEffect[] = [];
  const durations: Gw2NumericAttributes = {};
  let criticalChance = 0;
  // Gather ordinary declarations in one pass; conversion ordering remains the effect resolver's responsibility.
  for (const entry of contributions) {
    if (entry.attributeEffects) effects.push(...entry.attributeEffects);

    criticalChance += entry.traitCriticalChance ?? 0;
    for (const name in entry.traitDurations) {
      if (!Object.hasOwn(entry.traitDurations, name)) continue;

      const amount = entry.traitDurations[name];
      durations[name] = (durations[name] ?? 0) + amount;
    }
  }

  return {
    ...resolveAttributeEffects(seed, effects),
    durations,
    criticalChance
  };
}

interface DirectConversionGroup {
  readonly from: string;
  readonly toKey: (typeof ATTRIBUTE_KEYS)[keyof typeof ATTRIBUTE_KEYS] | undefined;
  readonly rounding: 'round' | 'floor' | 'none';
  traits: number;
  food: number;
  utility: number;
  reinforcement: number;
}

interface SeedConversionDelta {
  readonly key: (typeof ATTRIBUTE_KEYS)[keyof typeof ATTRIBUTE_KEYS];
  readonly amount: number;
}

interface SeedConversionCache {
  readonly conversions: Gw2AttributeConversionInputs['conversions'];
  readonly pool: Gw2AttributeConversionInputs['conversionPool'];
  readonly toKeys: readonly ((typeof ATTRIBUTE_KEYS)[keyof typeof ATTRIBUTE_KEYS] | undefined)[];
  readonly deltas: readonly SeedConversionDelta[];
  readonly reinforced: readonly SeedConversionDelta[];
}

const seedConversionCaches = new WeakMap<Gw2AttributeConversionInputs, SeedConversionCache>();

/** Precompute static seed conversion totals once per seed so ordinary stat samples skip grouping and rounding. */
function seedConversionCache(seed: Gw2AttributeConversionInputs): SeedConversionCache {
  const cached = seedConversionCaches.get(seed);

  if (cached && cached.conversions === seed.conversions && cached.pool === seed.conversionPool) return cached;

  const conversions = seed.conversions;
  const pool = seed.conversionPool;
  const toKeys: Array<(typeof ATTRIBUTE_KEYS)[keyof typeof ATTRIBUTE_KEYS] | undefined> = new Array(conversions.length);
  const groups: DirectConversionGroup[] = [];

  for (let index = 0; index < conversions.length; index += 1) {
    const conversion = conversions[index]!;
    const toKey = ATTRIBUTE_KEY_LOOKUP.get(conversion.to);
    toKeys[index] = toKey;
    const group = directConversionGroup(groups, conversion.from, toKey, conversion.rounding);
    const amount = (pool[conversion.from] ?? 0) * conversion.multiplier;

    if (conversion.source === 'food') group.food += amount;
    else if (conversion.source === 'utility') group.utility += amount;
    else group.reinforcement += amount;
  }

  const deltas: SeedConversionDelta[] = [];
  const reinforced: SeedConversionDelta[] = [];
  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index]!;
    const toKey = group.toKey;

    if (toKey === undefined) continue;

    const withFood = roundDirectConversion(group.food, group.rounding);
    const withUtility = roundDirectConversion(group.food + group.utility, group.rounding);
    const withReinforcement = roundDirectConversion(group.food + group.utility + group.reinforcement, group.rounding);
    const nonReinforced = withFood + (withUtility - withFood);

    if (nonReinforced) deltas.push({ key: toKey, amount: nonReinforced });

    const reinforcedDelta = withReinforcement - withUtility;

    if (reinforcedDelta) reinforced.push({ key: toKey, amount: reinforcedDelta });
  }

  const built: SeedConversionCache = { conversions, pool, toKeys, deltas, reinforced };
  seedConversionCaches.set(seed, built);
  return built;
}

/** Finds or creates the group for one source attribute, destination, and rounding policy. A group sums before it rounds. */
function directConversionGroup(
  groups: DirectConversionGroup[],
  from: string,
  toKey: (typeof ATTRIBUTE_KEYS)[keyof typeof ATTRIBUTE_KEYS] | undefined,
  rounding: DirectConversionGroup['rounding']
): DirectConversionGroup {
  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index]!;

    if (group.from === from && group.toKey === toKey && group.rounding === rounding) return group;
  }

  const group: DirectConversionGroup = { from, toKey, rounding, traits: 0, food: 0, utility: 0, reinforcement: 0 };
  groups.push(group);
  return group;
}

/** Applies a group's declared rounding policy to a conversion total. */
function roundDirectConversion(value: number, rounding: DirectConversionGroup['rounding']): number {
  return rounding === 'round' ? Math.round(value) : rounding === 'floor' ? Math.floor(value) : value;
}

/** Add ordinary declarations, then apply current-attribute conversions and actor projections without altering source pools. */
export function applyAttributeContributions(
  seed: Gw2AttributeConversionInputs,
  initial: Gw2Stats,
  contributions: readonly Gw2AttributeContributions[]
): Gw2Stats {
  const result: Gw2MutableStats = { ...initial };
  const commonConversionPool = seed.conversionPool;
  let eligibleConversionPool: Gw2NumericAttributes | Readonly<Gw2NumericAttributes> = commonConversionPool;
  let genericConversionPool: Gw2NumericAttributes | Readonly<Gw2NumericAttributes> = commonConversionPool;
  let mutableEligiblePool: Gw2NumericAttributes | undefined;
  let mutableGenericPool: Gw2NumericAttributes | undefined;
  let boonDurations: Record<string, number> | undefined;
  let conditionDurations: Record<string, number> | undefined;
  let criticalChance = 0;
  let uncapped = 0;
  let hasConversions = false;
  let hasTransforms = false;

  // Apply flat grants, durations, and scalar bonuses directly to result in one pass without intermediate maps.
  for (let entryIndex = 0; entryIndex < contributions.length; entryIndex += 1) {
    const entry = contributions[entryIndex]!;
    const effects = entry.attributeEffects;

    if (effects) {
      for (let effectIndex = 0; effectIndex < effects.length; effectIndex += 1) {
        const effect = effects[effectIndex]!;

        if (effect.enabled === false) continue;

        if (effect.kind === 'conversion') {
          hasConversions = true;
          continue;
        }

        const amount = effect.amount;

        if (!amount) continue;

        const key = ATTRIBUTE_KEY_LOOKUP.get(effect.to);

        if (key !== undefined) result[key] = (result[key] ?? 0) + amount;

        if (effect.feedsConversions === 'none') continue;

        if (effect.feedsConversions === 'profession-only') {
          if (eligibleConversionPool === genericConversionPool) {
            mutableEligiblePool = { ...eligibleConversionPool };
            eligibleConversionPool = mutableEligiblePool;
          }

          mutableEligiblePool![effect.to] = (mutableEligiblePool![effect.to] || 0) + amount;
        } else if (eligibleConversionPool === genericConversionPool) {
          if (eligibleConversionPool === commonConversionPool) {
            mutableEligiblePool = { ...commonConversionPool };
            eligibleConversionPool = mutableEligiblePool;
            mutableGenericPool = mutableEligiblePool;
            genericConversionPool = mutableEligiblePool;
          }

          mutableEligiblePool![effect.to] = (mutableEligiblePool![effect.to] || 0) + amount;
        } else {
          if (genericConversionPool === commonConversionPool) {
            mutableGenericPool = { ...commonConversionPool };
            genericConversionPool = mutableGenericPool;
          }

          mutableEligiblePool![effect.to] = (mutableEligiblePool![effect.to] || 0) + amount;
          mutableGenericPool![effect.to] = (mutableGenericPool![effect.to] || 0) + amount;
        }
      }
    }

    if (entry.traitCriticalChance) criticalChance += entry.traitCriticalChance;

    if (entry.uncappedBoonDuration) uncapped += entry.uncappedBoonDuration;

    if (entry.transforms?.length) hasTransforms = true;

    const traitDurations = entry.traitDurations;

    if (traitDurations) {
      for (const name in traitDurations) {
        if (!Object.hasOwn(traitDurations, name)) continue;

        const amount = traitDurations[name]!;

        if (!amount) continue;

        if (name === 'Condition Duration')
          result.conditionDurationBonus = (result.conditionDurationBonus ?? 0) + amount;
        else if (name === 'Boon Duration') result.boonDurationBonus = (result.boonDurationBonus ?? 0) + amount;
        else if (name === 'Quickness Duration' || name === 'Might Duration' || name === 'Fury Duration') {
          const boon = name.slice(0, -9).toLowerCase();
          boonDurations ??= { ...initial.boonDurationBonuses };
          boonDurations[boon] = (boonDurations[boon] ?? 0) + amount;
        } else if (name.endsWith(' Duration')) {
          const condition = name.slice(0, -9);
          const key = condition === 'Poison' ? CONDITION.POISONED : condition;
          conditionDurations ??= { ...initial.conditionDurationBonuses };
          conditionDurations[key] = (conditionDurations[key] ?? 0) + amount;
        }
      }
    }
  }

  let reinforced: readonly SeedConversionDelta[] | undefined;

  if (!hasConversions && genericConversionPool === commonConversionPool) {
    // Fast path: when no profession conversions or conversion-feeding flat grants ran, reuse cached seed deltas.
    if (seed.conversions.length) {
      const cached = seedConversionCache(seed);
      for (let index = 0; index < cached.deltas.length; index += 1) {
        const delta = cached.deltas[index]!;
        result[delta.key] = (result[delta.key] ?? 0) + delta.amount;
      }

      if (cached.reinforced.length) reinforced = cached.reinforced;
    }
  } else if (hasConversions || seed.conversions.length) {
    const groups: DirectConversionGroup[] = [];

    if (hasConversions) {
      for (let entryIndex = 0; entryIndex < contributions.length; entryIndex += 1) {
        const effects = contributions[entryIndex]!.attributeEffects;

        if (!effects) continue;

        for (let effectIndex = 0; effectIndex < effects.length; effectIndex += 1) {
          const effect = effects[effectIndex]!;

          if (effect.enabled === false || effect.kind !== 'conversion') continue;

          const pool = effect.input === 'common' ? commonConversionPool : eligibleConversionPool;
          directConversionGroup(groups, effect.from, ATTRIBUTE_KEY_LOOKUP.get(effect.to), effect.rounding).traits +=
            (pool[effect.from] ?? 0) * effect.multiplier;
        }
      }
    }

    if (seed.conversions.length) {
      const toKeys = seedConversionCache(seed).toKeys;
      for (let index = 0; index < seed.conversions.length; index += 1) {
        const conversion = seed.conversions[index]!;
        const group = directConversionGroup(groups, conversion.from, toKeys[index], conversion.rounding);
        const amount = (genericConversionPool[conversion.from] ?? 0) * conversion.multiplier;

        if (conversion.source === 'food') group.food += amount;
        else if (conversion.source === 'utility') group.utility += amount;
        else group.reinforcement += amount;
      }
    }

    let dynamicReinforced: SeedConversionDelta[] | undefined;

    // Preserve exact cumulative rounding order while deferring reinforced armor until after current-attribute transforms.
    for (let index = 0; index < groups.length; index += 1) {
      const group = groups[index]!;
      const toKey = group.toKey;

      if (toKey === undefined) continue;

      const foodTotal = group.traits + group.food;
      const utilityTotal = foodTotal + group.utility;
      const total = utilityTotal + group.reinforcement;
      const traits = roundDirectConversion(group.traits, group.rounding);
      const withFood = roundDirectConversion(foodTotal, group.rounding);
      const withUtility = roundDirectConversion(utilityTotal, group.rounding);
      const withReinforcement = roundDirectConversion(total, group.rounding);

      if (traits) result[toKey] = (result[toKey] ?? 0) + traits;

      const foodDelta = withFood - traits;

      if (foodDelta) result[toKey] = (result[toKey] ?? 0) + foodDelta;

      const utilityDelta = withUtility - withFood;

      if (utilityDelta) result[toKey] = (result[toKey] ?? 0) + utilityDelta;

      const reinforcedDelta = withReinforcement - withUtility;

      if (reinforcedDelta) {
        dynamicReinforced ??= [];
        dynamicReinforced.push({ key: toKey, amount: reinforcedDelta });
      }
    }

    reinforced = dynamicReinforced;
  }

  if (boonDurations) result.boonDurationBonuses = boonDurations;

  if (conditionDurations) result.conditionDurationBonuses = conditionDurations;

  if (criticalChance)
    result.professionCriticalChanceBonus = (initial.professionCriticalChanceBonus ?? 0) + criticalChance;

  if (uncapped) result.uncappedBoonDurationBonus = (initial.uncappedBoonDurationBonus ?? 0) + uncapped;

  if (hasTransforms) {
    // Current-attribute conversions precede actor projections regardless of declaration order.
    for (const entry of contributions)
      if (entry.transforms)
        for (const transform of entry.transforms)
          if (transform.kind === 'convert-current')
            result[transform.to] = (result[transform.to] ?? 0) + (result[transform.from] ?? 0) * transform.multiplier;
  }

  // Add the eligible-pool conversion without scaling final-only buffs or exposing it to later conversions.
  if (reinforced) {
    for (let index = 0; index < reinforced.length; index += 1) {
      const delta = reinforced[index]!;
      result[delta.key] = (result[delta.key] ?? 0) + delta.amount;
    }
  }

  if (!hasTransforms) return result;

  let projected: Gw2Stats = result;
  for (const entry of contributions)
    if (entry.transforms)
      for (const transform of entry.transforms)
        if (transform.kind === 'project')
          projected = transform.replace ? { ...transform.attributes } : { ...projected, ...transform.attributes };
  return projected;
}

/** Baseline and trait-adjusted Might are one phase, never ordinary conversion input. */
export function applyMightAttributes(
  initial: Gw2Stats,
  stacks: number,
  contributions: readonly Gw2AttributeContributions[]
): Gw2Stats {
  const might = Math.max(0, Math.min(25, stacks));

  if (!might) return initial;

  let power = 0;
  let conditionDamage = 0;
  for (const entry of contributions) {
    power += entry.mightPerStack?.power ?? 0;
    conditionDamage += entry.mightPerStack?.conditionDamage ?? 0;
  }

  return {
    ...initial,
    power: (initial.power ?? 0) + might * (MIGHT_ATTRIBUTE_BONUS_PER_STACK + power),
    conditionDamage: (initial.conditionDamage ?? 0) + might * (MIGHT_ATTRIBUTE_BONUS_PER_STACK + conditionDamage)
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
