import { ATTRIBUTE_NAMES, resolveAttributeContributions } from '@kadenar/gw2-build-calculator/attributes';
import type {
  Gw2AttributeContributions,
  Gw2AttributeSeed,
  Gw2NumericAttributes
} from '@kadenar/gw2-build-calculator/attributes';

import { attributeContext } from '#gw2/platform/attributes/evaluation.js';
import { attributeSeed } from '#gw2/platform/attributes/inputs.js';
import { hasTrait } from '#gw2/platform/builds/selected-traits.js';
import { gw2EffectExpiresAt } from '#gw2/platform/combat/effect-timing.js';
import { ACTOR } from '#gw2/platform/constants.js';
import type { Gw2ResolverEvent } from '#gw2/platform/events/resolver-event.js';
import type { MechanicCombatContext } from '#gw2/platform/profession-definition/mechanic-context.js';
import { readProfessionSpecializationState } from '#gw2/platform/profession-definition/state.js';
import { balanceNumber, balanceProfileNumber, requireBalanceProfile } from '#gw2/platform/skills/balance-profiles.js';
import type { BalanceProfile } from '#gw2/platform/skills/types.js';
import { elementalistBuffRequest } from '#gw2/professions/elementalist/core/events.js';
import { strengthOfStone } from '#gw2/professions/elementalist/core/traits/earth/index.js';
import { burningRage } from '#gw2/professions/elementalist/core/traits/fire/index.js';
import { ELEMENTALIST_TRAIT_IDS as TRAIT } from '#gw2/professions/elementalist/data/ids.js';
import type { CatalystState } from '#gw2/professions/elementalist/specializations/catalyst/state.js';
import { catalystState } from '#gw2/professions/elementalist/specializations/catalyst/state.js';
import type {
  ElementalistModifierContext,
  ElementalistRuntime,
  ElementalistRuntimeState
} from '#gw2/professions/elementalist/types.js';
import { activeStackCount, grantTimedStacks } from '#kernel/resources/timed-stacks.js';

/**
 * Adds timed Elemental Empowerment stacks: expired stacks are dropped first, and
 * once the cap is reached each new stack evicts the soonest-expiring one.
 */
export function grantCatalystElementalEmpowerment(
  state: CatalystState,
  at: number,
  duration: number,
  stacks: number,
  maximumStacks: number
): void {
  // Timed stacks use the same tick-aligned expiry as their emitted buff applications.
  const expiresAt = gw2EffectExpiresAt(at, Math.max(0, duration));
  state.elementalEmpowermentExpiries = grantTimedStacks(state.elementalEmpowermentExpiries, {
    at,
    expiresAt,
    count: Math.ceil(Math.max(1, stacks)),
    maximumStacks,
    retain: 'replace-earliest'
  }).sort((left, right) => left - right);
}

/** Track accepted empowerment grants independently of current selection so applied effects retain their lifetime. */
export function applyCatalystEmpowerment(
  context: MechanicCombatContext<ElementalistRuntimeState>,
  event: Gw2ResolverEvent
): void {
  const kind = (event.kind || '').toLowerCase();

  if (kind !== 'elemental empowerment' || !event.resolvedAudience?.includesSelf) {
    return;
  }

  const state = catalystState.from(context.profession);
  grantCatalystElementalEmpowerment(
    state,
    event.at,
    event.duration || 0,
    event.stacks || 1,
    balanceNumber(context.helpers, TRAIT.ELEMENTAL_EMPOWERMENT, 'maximumStacks')
  );
}

/** Baseline stacks enter through actual buff application so normal lifetime and recipient rules apply. */
export function grantBaseEmpowerment(runtime: ElementalistRuntime): void {
  const profile = requireBalanceProfile(runtime.helpers, TRAIT.ELEMENTAL_EMPOWERMENT);
  const duration = balanceProfileNumber(profile, 'duration');

  runtime.effects.emit(
    elementalistBuffRequest(
      {
        at: runtime.time,
        source: 'Trait',
        sourceId: TRAIT.ELEMENTAL_EMPOWERMENT,
        actorType: ACTOR.PLAYER,
        skillName: 'Elemental Empowerment',
        kind: 'elemental empowerment',
        stacks: balanceProfileNumber(profile, 'playerStacks'),
        duration
      },
      undefined
    )
  );
}

function catalystModifierState(context: ElementalistModifierContext): CatalystStateLike {
  return readProfessionSpecializationState<CatalystStateLike>(context.runtime?.profession, 'Catalyst') || {};
}

interface CatalystStateLike {
  readonly elementalEmpowermentExpiries?: readonly number[];
}

/** Empowerment declares bonuses from its named source, with per-stat rounding and no ordinary chaining. */
export function elementalEmpowermentAttributes(context: ElementalistModifierContext): Gw2AttributeContributions {
  // Attribute reads count live stacks without rebuilding or mutating the runtime pool.
  const timedStacks = activeStackCount(catalystModifierState(context).elementalEmpowermentExpiries || [], context.time);
  const elementalEmpowermentProfile = requireBalanceProfile(context.catalog, TRAIT.ELEMENTAL_EMPOWERMENT);
  const maximumStacks = balanceProfileNumber(elementalEmpowermentProfile, 'maximumStacks');
  const stacks = Math.min(maximumStacks, timedStacks);
  const multiplier = empowermentAttributeMultiplier(context, elementalEmpowermentProfile, stacks, maximumStacks);
  const pool = catalystAttributePool(context);
  return {
    attributeEffects: [
      ...(
        [
          'power',
          'precision',
          'toughness',
          'ferocity',
          'conditionDamage',
          'expertise',
          'concentration',
          'healingPower'
        ] as const
      ).map((stat) => {
        const bonus = (pool[stat] ?? 0) * multiplier;
        return {
          kind: 'flat' as const,
          to: ATTRIBUTE_NAMES[stat],
          feedsConversions: 'none' as const,
          amount: ['power', 'conditionDamage'].includes(stat) ? Math.round(bonus) : bonus
        };
      }),
      // Vitality includes Jade Bot stats and rounds jointly with Reinforced Armor without either bonus feeding the other.
      { kind: 'conversion', from: 'Vitality', to: 'Vitality', multiplier, input: 'common', rounding: 'round' }
    ]
  };
}

/** Empowered Empowerment substitutes its scaling at the same live-stack attribute boundary. */
function empowermentAttributeMultiplier(
  context: ElementalistModifierContext,
  profile: BalanceProfile,
  stacks: number,
  maximumStacks: number
): number {
  return hasTrait(context, TRAIT.EMPOWERED_EMPOWERMENT)
    ? stacks === maximumStacks
      ? balanceProfileNumber(profile, 'attributeConversion')
      : stacks * balanceProfileNumber(profile, 'coefficientMultiplier')
    : stacks * balanceProfileNumber(profile, 'attributePerStack');
}

const equipmentPools = new WeakMap<Gw2AttributeSeed, Readonly<Gw2NumericAttributes>>();

/** Cache only equipment eligibility; selected trait contributions must remain live for each query. */
function empowermentEquipmentPool(seed: Gw2AttributeSeed): Readonly<Gw2NumericAttributes> {
  const cached = equipmentPools.get(seed);

  if (cached) return cached;

  const pool = Object.freeze(
    Object.fromEntries(
      Object.entries(ATTRIBUTE_NAMES).map(([key, name]) => {
        const source = seed.sources[name];
        const amount = source
          ? ['base', 'gear', 'runes', 'infusions', 'food', 'jadeBotCore'].reduce(
              (sum, part) => sum + (source[part as keyof typeof source] ?? 0),
              0
            ) + (key === 'conditionDamage' ? source.utility : 0)
          : (seed.conversionPool[name] ?? 0);
        return [key, amount];
      })
    )
  );
  equipmentPools.set(seed, pool);
  return pool;
}

/** Empowerment reads common sources plus declared trait Condition Damage, excluding temporary buffs and passives. */
export function catalystAttributePool(context: ElementalistModifierContext): Gw2NumericAttributes {
  const facts = attributeContext(context, { catalog: context.catalog, modifierRulesById: new Map() });
  const seed = attributeSeed(context.config ?? {}, facts.weaponSet);
  const pool = empowermentEquipmentPool(seed);
  const traits = [burningRage, strengthOfStone].filter((trait) => hasTrait(context, trait.id));
  // Trait bonuses remain live and never alter the shared equipment source.
  const resolved = resolveAttributeContributions(
    seed,
    traits.map((trait) => trait.attributes!(facts))
  );
  const conditionDamage =
    pool.conditionDamage +
    (resolved.attributes['Condition Damage'] ?? 0) +
    (resolved.utilityAttributes['Condition Damage'] ?? 0);
  return { ...pool, conditionDamage };
}
