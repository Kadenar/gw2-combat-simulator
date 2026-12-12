/** Sample timestamp-aware calculation phases while keeping reusable arithmetic with its domain owners. */
import { applyMightAttributes } from '#gw2/platform/attributes/evaluation.js';
import { gw2StaticAttributes, type Gw2ResolvedStats } from '#gw2/platform/attributes/stats.js';
import { normalizeSelectedTraitIds } from '#gw2/platform/builds/selected-traits.js';
import type { Gw2QueryProfession } from '#gw2/platform/combat-calculation/profession-contract.js';
import type { Gw2TimelineIndex } from '#gw2/platform/combat-calculation/timeline-index.js';
import { createGw2TimelineIndex } from '#gw2/platform/combat-calculation/timeline-index.js';
import { MIGHT_ATTRIBUTE_BONUS_PER_STACK } from '#gw2/platform/combat/boons.js';
import { roundEffectDuration } from '#gw2/platform/combat/effect-timing.js';
import {
  BASE_CRITICAL_DAMAGE_MULTIPLIER,
  CRITICAL_DAMAGE_FEROCITY_CONTRIBUTOR,
  criticalChance,
  criticalDamageMultiplier,
  gw2ConditionDurationMultiplier
} from '#gw2/platform/combat/formulas.js';
import type { LiveEffectQueries } from '#gw2/platform/combat/live-effects.js';
import {
  specializeModifierHooks,
  type Gw2DamageInputs,
  type Gw2ModifierContext,
  type Gw2ModifierContribution
} from '#gw2/platform/combat/modifiers.js';
import { appliedEffectStacks } from '#gw2/platform/combat/query/effect-stacks.js';
import {
  conditionOwnerEvent,
  gw2EventActorType,
  isGw2IllusionEvent,
  isGw2PhantasmEvent,
  isGw2PlayerModifierOwnedEvent,
  isIndependentConditionOwner,
  usesIndependentCriticalProfile
} from '#gw2/platform/combat/state/event-ownership.js';
import type { Gw2RuntimeStateLike } from '#gw2/platform/combat/state/targets.js';
import {
  createPermanentTargetConditionStacks,
  targetConditionStacks,
  targetHasCondition
} from '#gw2/platform/combat/state/targets.js';
import { ACTOR, BOON, BOON_NAMES, CONDITION } from '#gw2/platform/constants.js';
import { UTILITY_STRIKE_DAMAGE_BONUSES } from '#gw2/platform/equipment/consumables/utilities.js';
import {
  relicConcentrationBonus,
  relicConditionDamageBonus,
  relicConditionDurationBonus,
  relicCriticalChanceBonus,
  relicOutgoingDamageBonus,
  relicStrikeMultiplier
} from '#gw2/platform/equipment/relics/query.js';
import { createRelicTimelineQueries } from '#gw2/platform/equipment/relics/runtime.js';
import type { Gw2RelicQueryOwner } from '#gw2/platform/equipment/relics/types.js';
import { rotationBuffContributions } from '#gw2/platform/equipment/rotation-grants.js';
import { gw2SigilSet } from '#gw2/platform/equipment/sigils/loadout.js';
import { severanceCriticalContribution } from '#gw2/platform/equipment/sigils/severance.js';
import type { SimulationEvent } from '#gw2/platform/events/events.js';
import type { Gw2CriticalChanceContributor } from '#gw2/platform/events/resolver-event.js';
import type { Gw2Config } from '#gw2/platform/simulation/config.js';
import { boundedNumber, clamp } from '#kernel/core/numeric.js';

interface CreateGw2CombatQueryOptions {
  readonly profession?: Gw2QueryProfession;
  /** Queries that inspect skill readiness require live cooldown state or an explicit preview policy. */
  readonly skillOnCooldown?: (skillId: import('#gw2/platform/skills/types.js').SkillId, time: number) => boolean;
  readonly config?: Gw2Config;
  readonly events?: readonly SimulationEvent[];
  readonly resolvedTimelineEvents?: readonly SimulationEvent[];
  /** Live execution can omit shared grant queries when neither commands nor preview assumptions can supply them. */
  readonly hasRotationBuffs?: boolean;
  /** Isolated stat previews may vary health; simulation configs cannot supply this query-only input. */
  readonly attributePreviewPlayerHealthFraction?: number;
}

/** Records a query-owned multiplier; neutral factors are omitted so previews list only active effects. */
function traceFactor(contributors: Gw2ModifierContribution[], id: string, label: string, value: number): void {
  if (Number.isFinite(value) && Math.abs(value - 1) > 1e-12)
    contributors.push({ id, label, bucket: 'multiplier', value });
}

/** Records a query-owned additive bonus; zero bonuses are omitted. */
function traceBonus(contributors: Gw2ModifierContribution[], id: string, label: string, value: number): void {
  if (Number.isFinite(value) && Math.abs(value) > 1e-12) contributors.push({ id, label, bucket: 'additive', value });
}

/**
 * Keeps a traced list faithful to the returned multiplier: (1 + Σ additive) × Π multipliers must equal the total, so
 * any factor not traced individually appears as one remainder.
 */
function closeContributions(contributors: Gw2ModifierContribution[], total: number): void {
  let additive = 0;
  let multiplier = 1;
  for (const contribution of contributors) {
    if (contribution.bucket === 'additive') additive += contribution.value;
    else multiplier *= contribution.value;
  }

  const product = (1 + additive) * multiplier;

  if (product > 0) traceFactor(contributors, 'other', 'Other effects', total / product);
}

/** Independent profiles replace owner attributes only when the packet supplies finite actor Power. */
function hasIndependentSummonProfile(event: SimulationEvent | null): boolean {
  return (
    event?.independentSummonStrike === true &&
    event.summonInheritsAttributes !== true &&
    Number.isFinite(Number(event.summonBasePower))
  );
}

/** Apply an independent actor profile after owner bonuses, before final condition replacements. */
function projectIndependentSummonAttributes(
  event: SimulationEvent | null,
  stats: Gw2ResolvedStats,
  mightStacks: number,
  independentProfile: boolean
): Gw2ResolvedStats {
  if (!event || !independentProfile) return stats;

  const inheritCriticalAttributes = event.summonInheritsCriticalAttributes === true;
  return {
    ...stats,
    power: Number(event.summonBasePower) + mightStacks * MIGHT_ATTRIBUTE_BONUS_PER_STACK,
    precision: inheritCriticalAttributes ? stats.precision : Number(event.summonBasePrecision ?? 1000),
    ferocity: inheritCriticalAttributes ? stats.ferocity : Number(event.summonBaseFerocity ?? 0),
    conditionDamage:
      Number(event.summonBaseConditionDamage ?? stats.conditionDamage) + mightStacks * MIGHT_ATTRIBUTE_BONUS_PER_STACK,
    expertise: Number(event.summonBaseExpertise ?? stats.expertise),
    conditionDurationBonus: 0,
    conditionDurationBonuses: {}
  };
}

/**
 * Combines combat calculations, equipment rules, and profession hooks into values shared by simulation and attribute previews.
 * With a runtime, queries read buffs, weapon sets, profession state, conditions, and equipment effects at the current
 * timestamp. They do not read future entries in the completed event stream.
 */
export function createGw2CombatQuery({
  profession,
  config = {},
  skillOnCooldown,
  events = [],
  resolvedTimelineEvents,
  hasRotationBuffs = true,
  attributePreviewPlayerHealthFraction
}: CreateGw2CombatQueryOptions = {}): Readonly<Gw2CombatQuery> {
  if (!profession?.id) {
    throw new TypeError('GW2 combat query requires a profession.');
  }

  const activeProfession = profession;
  // Snapshot the canonical build selection so later edits cannot change an existing query's trait membership.
  const traits = normalizeSelectedTraitIds(config.selectedTraitIds);
  // Specialize compiled modifier rules once for this query's fixed trait set to skip unselected traits on hot ticks.
  const specializedModifiers = specializeModifierHooks(activeProfession.calculations, traits);
  const modifyCriticalChance =
    specializedModifiers?.modifyCriticalChance ?? activeProfession.calculations.modifyCriticalChance;
  const modifyCriticalDamage =
    specializedModifiers?.modifyCriticalDamage ?? activeProfession.calculations.modifyCriticalDamage;
  const modifyStrikeDamage =
    specializedModifiers?.modifyStrikeDamage ?? activeProfession.calculations.modifyStrikeDamage;
  const modifyConditionDamage =
    specializedModifiers?.modifyConditionDamage ?? activeProfession.calculations.modifyConditionDamage;
  const modifyConditionDuration =
    specializedModifiers?.modifyConditionDuration ?? activeProfession.calculations.modifyConditionDuration;
  const modifyConditionBaseDuration =
    specializedModifiers?.modifyConditionBaseDuration ?? activeProfession.calculations.modifyConditionBaseDuration;
  const configuredTargetConditionStacks = createPermanentTargetConditionStacks(config);
  const timeline = createGw2TimelineIndex({
    config,
    playerAlacrityRechargeRate: profession.playerAlacrityRechargeRate,
    skillOnCooldown,
    events: resolvedTimelineEvents ?? events,
    resolved: resolvedTimelineEvents != null
  });
  const historicalRelicContext = Object.freeze({
    config,
    relic: createRelicTimelineQueries(config.relic, resolvedTimelineEvents ?? events)
  });
  const playerRecipient = Object.freeze({ actor: ACTOR.PLAYER });
  // Reuse one relic wrapper per live relic owner instead of allocating `{ config, relic }` on every statsAt query.
  let cachedRuntimeRelic: Gw2RelicQueryOwner | undefined;
  let cachedRelicContext: { readonly config: Gw2Config; readonly relic: Gw2RelicQueryOwner } | undefined;
  const recordedRelicBuffs = { queries: timeline.playerBuffs };
  // `query` is assigned after `completedQuery` is constructed. Hook handlers
  // that reference `query` are only called during scheduling/resolution (after
  // this function returns), so the null-during-construction window is safe.
  // Live relic state owns earned activations. Like strike queries, duration queries without a runtime read recorded
  // grants, and a partial runtime sees only the grants it supplies.
  const equipmentConditionDurationBonus = (runtime: Gw2QueryRuntime | null | undefined, at: number): number =>
    relicConditionDurationBonus(
      runtime?.relic
        ? runtime
        : { relic: historicalRelicContext.relic, liveEffects: runtime ? runtime.liveEffects : recordedRelicBuffs },
      at
    );

  const activeConfigsByWeaponSet = new Map<number, Gw2Config>();
  const staticAttributesByWeaponSet = new Map<number, Gw2ResolvedStats>();
  /**
   * Shares one weapon-set input across samples because every later attribute phase copies on write.
   * Freezing turns any missed in-place write into an immediate failure rather than a leak between samples.
   */
  const staticAttributesAt = (weaponSet: number): Gw2ResolvedStats => {
    const normalizedWeaponSet = weaponSet === 2 ? 2 : 1;
    let base = staticAttributesByWeaponSet.get(normalizedWeaponSet);

    if (!base) {
      const attributes = gw2StaticAttributes(activeConfigForWeaponSet(normalizedWeaponSet), normalizedWeaponSet);
      base = Object.freeze({
        ...attributes,
        boonDurationBonuses: Object.freeze(attributes.boonDurationBonuses),
        conditionDurationBonuses: Object.freeze(attributes.conditionDurationBonuses)
      });
      staticAttributesByWeaponSet.set(normalizedWeaponSet, base);
    }

    return base;
  };

  /** Builds each weapon-set-specific hook configuration once per combat query. */
  function activeConfigForWeaponSet(weaponSet: number): Gw2Config {
    const normalizedWeaponSet = weaponSet === 2 ? 2 : 1;
    const cached = activeConfigsByWeaponSet.get(normalizedWeaponSet);

    if (cached) return cached;

    const resolved = { ...config, startingWeaponSet: normalizedWeaponSet };
    activeConfigsByWeaponSet.set(normalizedWeaponSet, resolved);
    return resolved;
  }

  let query: Readonly<Gw2CombatQuery> | null = null;

  /** Ordinary summons ignore the player's configured boons. The mech also uses its own boons while inheriting attributes. */
  const isBoonIsolatedSummonEvent = (event: SimulationEvent | null | undefined): boolean =>
    gw2EventActorType(event) === ACTOR.SUMMON &&
    (event?.summonUsesOwnBoons === true || (event?.summonInheritsAttributes !== true && !isGw2PhantasmEvent(event)));
  const summonCompanionId = (event: SimulationEvent | null | undefined): string | null => {
    if (!event || gw2EventActorType(event) !== ACTOR.SUMMON) return null;

    if (event.summonOwner) return String(event.summonOwner);

    return null;
  };

  // Companion reads go through the shared owner: a retired companion has no live store, so a query before its
  // retirement must replay its accepted grants from the timeline instead of reading zero.
  const companionStacksAt = (
    kind: string,
    time: number,
    maximum: number,
    runtime: Gw2QueryRuntime | null | undefined,
    event: SimulationEvent | null | undefined
  ): number =>
    appliedEffectStacks({ runtime, timeline, time }, kind, maximum, {
      actor: 'companion',
      companionId: summonCompanionId(event)
    });

  // Might stays capped at 25; isolated companions read only grants addressed to their own incarnation.
  const mightStacksAt = (
    time: number,
    runtime: Gw2QueryRuntime | null | undefined,
    event: SimulationEvent | null | undefined
  ): number => {
    const kind = BOON.MIGHT;
    const maximum = 25;
    const isolatedSummon = isBoonIsolatedSummonEvent(event);
    // Isolated summons don't inherit the player's configured permanent boons -
    // they only receive boons explicitly targeted at summons via the runtime.
    const configured = isolatedSummon ? 0 : Number(config.boons?.[kind] || 0);

    if (isolatedSummon) return companionStacksAt(kind, time, maximum, runtime, event);

    // Nonnegative dynamic grants cannot change an already-capped permanent assumption.
    if (configured >= maximum) return maximum;

    const queries = runtime?.liveEffects?.queries;
    const dynamic = queries
      ? queries.stacks(kind, time, maximum, playerRecipient)
      : appliedEffectStacks({ runtime, timeline, time }, kind, maximum, playerRecipient, 1);
    return clamp(configured + dynamic, 0, maximum);
  };

  const furyActiveAt = (
    time: number,
    runtime: Gw2QueryRuntime | null | undefined,
    event: SimulationEvent | null | undefined
  ): boolean => {
    if (event?.summonIgnoresBoons === true) return false;

    // Fury follows the chosen recipient even when the companion inherits critical attributes.
    if (
      isGw2IllusionEvent(event) ||
      (isBoonIsolatedSummonEvent(event) &&
        (event?.summonUsesOwnBoons === true || event?.summonInheritsCriticalAttributes !== true))
    )
      return companionStacksAt(BOON.FURY, time, 1, runtime, event) > 0;

    if (config.boons?.fury) return true;

    const queries = runtime?.liveEffects?.queries;
    return (
      (queries
        ? queries.stacks(BOON.FURY, time, 1, playerRecipient)
        : appliedEffectStacks({ runtime, timeline, time }, BOON.FURY, 1)) > 0
    );
  };

  /**
   * Independent summons consume only explicitly summon-targeted applications.
   */
  const summonMightStacksAt = (
    time: number,
    runtime: Gw2QueryRuntime | null | undefined,
    event: SimulationEvent | null | undefined
  ): number => {
    if (event?.summonIgnoresBoons === true) return 0;

    return companionStacksAt(BOON.MIGHT, time, 25, runtime, event);
  };

  // Reuse normalized assumptions while the canonical target owner caps their combined live intensity.
  const targetConditionStacksAt = (condition: string, time: number, runtime: Gw2QueryRuntime | null = null): number =>
    targetConditionStacks(config, condition, time, runtime, configuredTargetConditionStacks(condition));

  const vulnerabilityStacksAt = (time: number, runtime: Gw2QueryRuntime | null | undefined): number =>
    targetConditionStacksAt(CONDITION.VULNERABILITY, time, runtime);

  const activeWeaponSetAt = (time: number, runtime: Gw2QueryRuntime | null | undefined): number => {
    const runtimeSet = Number(runtime?.activeWeaponSet);
    return runtimeSet === 1 || runtimeSet === 2 ? runtimeSet : timeline.activeWeaponSetAt(time);
  };

  const activeSigilSetAt = (time: number, runtime: Gw2QueryRuntime | null | undefined) =>
    gw2SigilSet(config, activeWeaponSetAt(time, runtime));
  // Swap strikes sample outgoing attributes and profession conditions without rolling back the equipped sigils.
  const attributeWeaponSetAt = (time: number, event: SimulationEvent | null, runtime: Gw2QueryRuntime | null): number =>
    event?.weaponSwapFromSet ?? activeWeaponSetAt(time, runtime);

  const modifierContext = (
    time: number,
    event: SimulationEvent | null = null,
    condition: string | null = null,
    runtime: Gw2QueryRuntime | null = null,
    damageInputs?: Gw2DamageInputs,
    conditionSample?: Gw2ConditionSample,
    criticalChanceContributors?: Gw2CriticalChanceContributor[],
    damageContributors?: Gw2ModifierContribution[],
    durationContributors?: Gw2ModifierContribution[],
    criticalDamageContributors?: Gw2ModifierContribution[]
  ): Gw2ModifierContext => {
    const weaponSet = attributeWeaponSetAt(time, event, runtime);
    // Project only the profession query view; equipment queries and the live runtime retain the destination set.
    const modifierRuntime = event?.weaponSwapFromSet == null ? runtime : { ...runtime, activeWeaponSet: weaponSet };
    return {
      catalog: activeProfession.catalog,
      config: activeConfigForWeaponSet(weaponSet),
      attributePreviewPlayerHealthFraction,
      time,
      event,
      skillId: event?.skillId ?? null,
      sourceId: event?.sourceId ?? null,
      actorType: event ? gw2EventActorType(event) : null,
      condition,
      traits,
      query: query ?? undefined,
      timeline,
      events,
      runtime: modifierRuntime,
      damageInputs,
      conditionSample,
      criticalChanceContributors,
      damageContributors,
      durationContributors,
      criticalDamageContributors
    };
  };

  const statsAt = (
    time: number,
    event: SimulationEvent | null = null,
    runtime: Gw2QueryRuntime | null = null
  ): Gw2ResolvedStats => {
    if (event?.type === 'condition') event = conditionOwnerEvent(event);

    const activeWeaponSet = attributeWeaponSetAt(time, event, runtime);
    const context = modifierContext(time, event, null, runtime) as {
      -readonly [Key in keyof Gw2ModifierContext]: Gw2ModifierContext[Key];
    };
    // Shared grants join profession declarations so fixed actor projections can replace their bonuses.
    const professionContributions = activeProfession.calculations.attributeContributions?.(context) ?? [];
    const contributions = hasRotationBuffs
      ? [
          ...professionContributions,
          ...rotationBuffContributions(runtime ? runtime.liveEffects?.queries : recordedRelicBuffs.queries, time)
        ]
      : professionContributions;
    // Populate the fresh context directly instead of allocating a second 20-field spread copy per sample.
    context.attributeContributions = contributions;
    const mightStats = applyMightAttributes(
      staticAttributesAt(activeWeaponSet),
      mightStacksAt(time, runtime, event),
      contributions
    );
    const professionStats = activeProfession.calculations.modifyAttributes(context, mightStats) as Gw2ResolvedStats;
    // Time-varying relic Condition Damage (e.g. Relic of Thorns +30/stack) folds
    // into the sampled attribute so every downstream condition tick scales with it.
    // Query runtimes supply live relic state; the combat query owns the configuration that attribute rules require.
    let relicContext = historicalRelicContext;

    if (runtime?.relic) {
      if (cachedRuntimeRelic !== runtime.relic) {
        cachedRuntimeRelic = runtime.relic;
        cachedRelicContext = { config, relic: runtime.relic };
      }

      relicContext = cachedRelicContext!;
    }

    const relicConditionDamage = relicConditionDamageBonus(relicContext, time);
    // Concentration belongs to sampled attributes so player and companion boons share the same earned bonus.
    const relicConcentration = relicConcentrationBonus(relicContext, time);
    const equipmentStats =
      relicConditionDamage > 0 || relicConcentration > 0
        ? {
            ...professionStats,
            conditionDamage: professionStats.conditionDamage + relicConditionDamage,
            concentration: professionStats.concentration + relicConcentration
          }
        : professionStats;

    // Classify once per query; only independent profiles using Might sample their companion's live boon state.
    const independentProfile = hasIndependentSummonProfile(event);
    const summonMightStacks = independentProfile ? summonMightStacksAt(time, runtime, event) : 0;
    const actorStats = projectIndependentSummonAttributes(event, equipmentStats, summonMightStacks, independentProfile);

    // Apply replacements once, after specialization bonuses, relics, and owner-specific stat profiles.
    return event?.type === 'condition'
      ? (activeProfession.calculations.modifyConditionAttributes(context, actorStats) as Gw2ResolvedStats)
      : actorStats;
  };

  const completedQuery: Readonly<Gw2CombatQuery> = Object.freeze({
    statsAt,
    mightStacksAt,
    furyActiveAt,
    vulnerabilityStacksAt,
    // Strike resolution supplies its same-event stats; standalone previews can sample them here.
    critical(
      event: SimulationEvent,
      time: number,
      runtime: Gw2QueryRuntime | null = null,
      sampledStats?: Gw2ResolvedStats,
      damageContributors?: Gw2ModifierContribution[]
    ) {
      // Preserve the hit's boon fact even when forced critical chance replaces its presentation contributors.
      const furyActive = furyActiveAt(time, runtime, event);

      if (usesIndependentCriticalProfile(event)) {
        const summonFuryBonus = furyActive ? 0.25 : 0;
        const professionBonus =
          event.summonUsesProfessionModifiers === true
            ? ((sampledStats ?? statsAt(time, event, runtime)).professionCriticalChanceBonus ?? 0) / 100
            : 0;
        const baseChance = Number(event.summonCriticalChance ?? 0.05) + summonFuryBonus + professionBonus;
        const chance =
          event.summonUsesProfessionModifiers === true
            ? modifyCriticalChance(modifierContext(time, event, null, runtime), baseChance)
            : baseChance;
        return {
          furyActive,
          chance: event.canCrit === false ? 0 : clamp(chance, 0, 1),
          damage: Math.max(1, Number(event.summonCriticalDamage ?? 1.5))
        };
      }

      const stats = sampledStats ?? statsAt(time, event, runtime);
      // Scores and batch observations retain critical facts and rolls without presentation labels.
      let contributors: Gw2CriticalChanceContributor[] | undefined =
        runtime?.output === 'score' || runtime?.output === 'observations' ? undefined : [];
      const addContributor = (id: string, label: string, amount: number) => {
        if (!contributors || Math.abs(amount) <= Number.EPSILON) return;

        contributors.push({ id, label, amount });
      };

      let chance = criticalChance(stats.precision);
      const professionAttributeBonus = (stats.professionCriticalChanceBonus ?? 0) / 100;
      addContributor('precision', 'Precision', chance);
      // Illusions inherit only the summoner's base (precision-derived) crit
      // chance. Player-only bonuses, including configured critical chance and weapon
      // sigils, do not apply to them.
      const illusionEvent = isGw2IllusionEvent(event);

      if (!illusionEvent) {
        const configuredBonus = (stats.criticalChanceBonus || 0) / 100;
        chance += configuredBonus;
        addContributor('configured-bonus', 'Configured bonus', configuredBonus);
        const sigilBonus = (activeSigilSetAt(time, runtime).criticalChanceBonus || 0) / 100;
        chance += sigilBonus;
        addContributor('active-sigils', 'Active weapon sigils', sigilBonus);
      }

      chance += professionAttributeBonus;
      addContributor('profession-attributes', 'Profession attributes', professionAttributeBonus);

      if (furyActive) {
        chance += 0.25;
        addContributor(BOON.FURY, BOON_NAMES[BOON.FURY], 0.25);
      }

      const professionContributors: Gw2CriticalChanceContributor[] | undefined = contributors ? [] : undefined;
      const beforeProfession = chance;
      chance = modifyCriticalChance(
        modifierContext(time, event, null, runtime, undefined, undefined, professionContributors),
        chance
      );

      if (contributors && professionContributors) {
        const tracedProfessionAmount = professionContributors.reduce((sum, contributor) => sum + contributor.amount, 0);
        contributors.push(...professionContributors);
        addContributor(
          'profession-effects',
          'Other profession effects',
          chance - beforeProfession - tracedProfessionAmount
        );
      }

      const relicBonus = relicCriticalChanceBonus(
        runtime?.relic ? runtime : historicalRelicContext,
        event,
        mightStacksAt(time, runtime, event)
      );
      chance += relicBonus;
      addContributor('relic', 'Relic', relicBonus);
      let damage = criticalDamageMultiplier(stats.ferocity);
      damageContributors?.push({
        id: CRITICAL_DAMAGE_FEROCITY_CONTRIBUTOR,
        label: 'Ferocity',
        bucket: 'additive',
        value: damage - BASE_CRITICAL_DAMAGE_MULTIPLIER
      });
      damage = modifyCriticalDamage(
        modifierContext(
          time,
          event,
          null,
          runtime,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          damageContributors
        ),
        damage
      );
      const severanceCritical = severanceCriticalContribution(runtime, time);
      chance += severanceCritical.chance;
      contributors?.push(...severanceCritical.chanceContributors);
      damage += severanceCritical.damage;

      // Severance's Ferocity joins after profession scaling, so it is traced as its own step rather than in the stat.
      if (severanceCritical.damage)
        damageContributors?.push({
          id: 'sigil-severance',
          label: 'Severance',
          bucket: 'additive',
          value: severanceCritical.damage
        });

      let chanceBeforeCap = chance;

      if (event.canCrit === false) chance = 0;

      // forceCrit (e.g. Wild Blow) overrides everything including canCrit=false.
      if (event.forceCrit) {
        chance = 1;
        chanceBeforeCap = 1;

        if (contributors)
          contributors = [
            {
              id: 'forced-critical-hit',
              label: 'Forced critical hit',
              amount: 1
            }
          ];
      }

      return {
        furyActive,
        chance: clamp(chance, 0, 1),
        chanceBeforeCap,
        contributors,
        damage: Math.max(1, damage || 1)
      };
    },
    strikeMultiplier(
      event: SimulationEvent,
      time: number,
      runtime: Gw2QueryRuntime | null = null,
      contributors?: Gw2ModifierContribution[]
    ) {
      const relicContext = runtime?.relic ? runtime : historicalRelicContext;
      const usesEquipment = event.summonUsesEquipmentModifiers !== false;
      const relicBonus = usesEquipment ? relicOutgoingDamageBonus(relicContext, time) : 0;
      const modifier = modifyStrikeDamage;
      const vulnerability = 1 + vulnerabilityStacksAt(time, runtime) / 100;

      let total: number;

      if (event.independentSummonStrike === true) {
        // Independent profiles apply the eligible outgoing relic bonus to their own base.
        const base = vulnerability * Number(event.summonStrikeMultiplier ?? 1) * (1 + relicBonus);
        total =
          event.summonUsesProfessionModifiers === true
            ? modifier(modifierContext(time, event, null, runtime, undefined, undefined, undefined, contributors), base)
            : base;

        if (contributors) traceFactor(contributors, 'target.vulnerability', CONDITION.VULNERABILITY, vulnerability);
      } else {
        const sigils = activeSigilSetAt(time, runtime);
        // Additive sigil bonuses have one representation; ineligible actors receive no contribution.
        const sigilBonus = usesEquipment ? (sigils.strikeAdd ?? 0) : 0;
        const timeOfDayMultiplier = config.timeOfDay === 'night' ? sigils.nightStrikeMultiplier || 1 : 1;
        const utilityMultiplier = 1 + (UTILITY_STRIKE_DAMAGE_BONUSES[config.utility || ''] || 0) / 100;
        const playerMultiplier =
          event.actorType !== ACTOR.SUMMON && isGw2PlayerModifierOwnedEvent(event)
            ? (config.modifiers?.playerStrike ?? 1)
            : 1;
        // Independent factors retain their established order; only additive equipment enters the shared bucket.
        const base =
          vulnerability *
          timeOfDayMultiplier *
          (sigils.strikeMultiplier || 1) *
          utilityMultiplier *
          playerMultiplier *
          (config.modifiers?.strike || 1);
        total = modifier(
          modifierContext(
            time,
            event,
            null,
            runtime,
            { strikeSigilBonus: sigilBonus, equipmentBonus: relicBonus },
            undefined,
            undefined,
            contributors
          ),
          base
        );

        if (contributors) {
          // Query-owned factors sit outside the profession hook; any untraced remainder stays visible as one entry.
          traceFactor(contributors, 'target.vulnerability', CONDITION.VULNERABILITY, vulnerability);
          traceFactor(contributors, 'equipment.night', 'Night sigil', timeOfDayMultiplier);
          traceFactor(contributors, 'equipment.sigil-multiplier', 'Sigils', sigils.strikeMultiplier || 1);
          traceFactor(contributors, 'equipment.utility', 'Utility', utilityMultiplier);
          // Fractal buffs are currently the only source of playerStrike; revise this label if another source is added.
          traceFactor(contributors, 'config.player-strike', 'Fractal buffs', playerMultiplier);
          traceFactor(contributors, 'config.strike', 'Configured modifier', config.modifiers?.strike || 1);
        }
      }

      // Equipment scales the completed profession result. A live query sees only grants already applied.
      const equipmentFactor = usesEquipment
        ? relicStrikeMultiplier(
            {
              config,
              helpers: activeProfession.catalog,
              relic: relicContext.relic,
              totals: runtime?.totals,
              environmentDamage: runtime?.environmentDamage,
              encounter: runtime?.encounter,
              conditionState: runtime?.conditionState,
              liveEffects: runtime ? runtime.liveEffects : recordedRelicBuffs
            },
            event.at === time ? event : { ...event, at: time }
          )
        : 1;

      if (contributors) {
        closeContributions(contributors, total);
        traceFactor(contributors, 'equipment.strike', 'Equipment', equipmentFactor);
      }

      return total * equipmentFactor;
    },
    conditionMultiplier(
      name: string,
      time: number,
      event: SimulationEvent | null = null,
      runtime: Gw2QueryRuntime | null = null,
      sample?: Gw2ConditionSample,
      contributors?: Gw2ModifierContribution[]
    ) {
      // Capture the original actor before condition inheritance rewrites summon ownership.
      const playerMultiplier =
        event?.actorType !== ACTOR.SUMMON && isGw2PlayerModifierOwnedEvent(event)
          ? (config.modifiers?.playerCondition ?? 1)
          : 1;
      event = conditionOwnerEvent(event);
      const relicContext = runtime?.relic ? runtime : historicalRelicContext;
      const usesEquipmentModifiers = event?.summonUsesEquipmentModifiers !== false;
      // Reuse the pass's relic bonus when buffering multiple stacks at the same timestamp.
      let relicBonus = 0;

      if (usesEquipmentModifiers) {
        if (sample) {
          relicBonus =
            sample.relicOutgoingDamageBonus ??
            (sample.relicOutgoingDamageBonus = relicOutgoingDamageBonus(relicContext, time));
        } else {
          relicBonus = relicOutgoingDamageBonus(relicContext, time);
        }
      }

      const sigils = activeSigilSetAt(time, runtime);
      // Ordinary summon conditions use their player's bonuses; independent pet/mech owners never inherit Bursting.
      const usesSigil = usesEquipmentModifiers && !isIndependentConditionOwner(event);
      const sigilBonus = usesSigil ? (sigils.conditionAdd ?? 0) : 0;
      const modifier = modifyConditionDamage;
      const vulnerability = 1 + (sample?.vulnerabilityStacks ?? vulnerabilityStacksAt(time, runtime)) / 100;
      // Equipment enters the canonical evaluator's additive bucket, separate from target and configured factors.
      const base = vulnerability * playerMultiplier * (config.modifiers?.condition || 1);
      const total = modifier(
        modifierContext(
          time,
          event,
          name,
          runtime,
          { conditionSigilBonus: sigilBonus, equipmentBonus: relicBonus },
          sample,
          undefined,
          contributors
        ),
        base
      );

      if (contributors) {
        traceFactor(contributors, 'target.vulnerability', CONDITION.VULNERABILITY, vulnerability);
        traceFactor(contributors, 'config.condition', 'Configured modifier', config.modifiers?.condition || 1);
        // Fractal buffs are currently the only source of playerCondition; revise this label if another source is added.
        traceFactor(contributors, 'config.player-condition', 'Fractal buffs', playerMultiplier);
        closeContributions(contributors, total);
      }

      return total;
    },
    conditionDurationMultiplier(
      name: string,
      time: number,
      stats: Gw2ResolvedStats = statsAt(time),
      event: SimulationEvent | null = null,
      runtime: Gw2QueryRuntime | null = null,
      contributors?: Gw2ModifierContribution[]
    ) {
      event = conditionOwnerEvent(event);
      const sigils = activeSigilSetAt(time, runtime);
      const usesEquipmentModifiers = event?.summonUsesEquipmentModifiers !== false;
      // Independent pet/mech conditions cannot inherit player duration sigils, just as they cannot inherit Bursting.
      const usesSigil = usesEquipmentModifiers && !isIndependentConditionOwner(event);
      const sigilBonus = usesSigil
        ? ((sigils.conditionDurationBonus || 0) + (sigils.conditionDurationBonuses?.[name] || 0)) / 100
        : 0;
      const relicBonus = usesEquipmentModifiers ? equipmentConditionDurationBonus(runtime, time) : 0;
      const base = gw2ConditionDurationMultiplier(name, stats, sigilBonus + relicBonus);

      if (contributors) {
        // Gear, sigils, and relics are summed into the base multiplier before profession rules run.
        traceBonus(contributors, 'stats.condition-duration', 'Expertise and gear', base - 1 - sigilBonus - relicBonus);
        traceBonus(contributors, 'equipment.sigils', 'Sigils', sigilBonus);
        traceBonus(contributors, 'equipment.relic', 'Relic', relicBonus);
      }

      const modified = modifyConditionDuration(
        modifierContext(time, event, name, runtime, undefined, undefined, undefined, undefined, contributors),
        base
      );
      // Clamped to [1, 2]: condition duration never drops below baseline and
      // cannot exceed +100% regardless of how many sources stack.
      const total = boundedNumber(modified || 1, 1, 1, 2);

      if (contributors) {
        traceFactor(contributors, 'duration.cap', 'Duration cap (+100%)', total / (modified || 1));
        closeContributions(contributors, total);
      }

      return total;
    },
    conditionBaseDurationMultiplier(
      name: string,
      time: number,
      event: SimulationEvent | null = null,
      runtime: Gw2QueryRuntime | null = null
    ) {
      event = conditionOwnerEvent(event);
      return Math.max(0, modifyConditionBaseDuration(modifierContext(time, event, name, runtime), 1) || 0);
    },
    targetConditionStacks: targetConditionStacksAt,
    targetHasCondition(condition: string, time: number, runtime: Gw2QueryRuntime | null = null) {
      return targetHasCondition(config, condition, time, runtime, configuredTargetConditionStacks(condition));
    },
    timeline
  });
  query = completedQuery;
  return completedQuery;
}

export interface Gw2QueryRuntime extends Gw2RuntimeStateLike {
  readonly environmentDamage?: number;
  readonly output?: 'detailed' | 'score' | 'damage' | 'observations';
  readonly liveEffects?: { readonly queries: LiveEffectQueries };
  readonly activeWeaponSet?: number;
  readonly relic?: Gw2RelicQueryOwner;
  readonly profession?: object | null;
}

export interface Gw2CriticalResult {
  chance: number;
  damage: number;
  didCrit?: boolean;
  readonly chanceBeforeCap?: number;
  readonly furyActive?: boolean;
  readonly contributors?: readonly Gw2CriticalChanceContributor[];
}

/** Facts shared only while one condition-buffer pass observes an unchanged target/runtime state. */
export interface Gw2ConditionSample {
  readonly vulnerabilityStacks: number;
  readonly modifierValues: Map<object, number | null>;
  relicOutgoingDamageBonus?: number;
}

export interface Gw2CombatQuery {
  statsAt(time: number, event?: SimulationEvent | null, runtime?: Gw2QueryRuntime | null): Gw2ResolvedStats;
  mightStacksAt(time: number, runtime?: Gw2QueryRuntime | null, event?: SimulationEvent | null): number;
  furyActiveAt(time: number, runtime?: Gw2QueryRuntime | null, event?: SimulationEvent | null): boolean;
  vulnerabilityStacksAt(time: number, runtime?: Gw2QueryRuntime | null): number;
  /** An optional sink receives the ordered critical-damage steps; it never changes the returned multiplier. */
  critical(
    event: SimulationEvent,
    time: number,
    runtime?: Gw2QueryRuntime | null,
    sampledStats?: Gw2ResolvedStats,
    damageContributors?: Gw2ModifierContribution[]
  ): Gw2CriticalResult;
  /** Return the complete outgoing multiplier for a scaling strike, optionally tracing each contribution. */
  strikeMultiplier(
    event: SimulationEvent,
    time: number,
    runtime?: Gw2QueryRuntime | null,
    contributors?: Gw2ModifierContribution[]
  ): number;
  conditionMultiplier(
    name: string,
    time: number,
    event?: SimulationEvent | null,
    runtime?: Gw2QueryRuntime | null,
    sample?: Gw2ConditionSample,
    contributors?: Gw2ModifierContribution[]
  ): number;
  conditionDurationMultiplier(
    name: string,
    time: number,
    stats?: Gw2ResolvedStats,
    event?: SimulationEvent | null,
    runtime?: Gw2QueryRuntime | null,
    contributors?: Gw2ModifierContribution[]
  ): number;
  conditionBaseDurationMultiplier(
    name: string,
    time: number,
    event?: SimulationEvent | null,
    runtime?: Gw2QueryRuntime | null
  ): number;
  targetConditionStacks(condition: string, time: number, runtime?: Gw2QueryRuntime | null): number;
  targetHasCondition(condition: string, time: number, runtime?: Gw2QueryRuntime | null): boolean;
  readonly timeline: Readonly<Gw2TimelineIndex>;
}

/** Snapshots natural condition duration at application time; each phase owns its stacks and observation window. */
export function conditionApplicationDuration(
  query: Readonly<Gw2CombatQuery>,
  name: string,
  event: SimulationEvent,
  runtime: Gw2QueryRuntime,
  trace?: Gw2ConditionDurationTrace
): number {
  const stats = query.statsAt(event.at, event, runtime);
  const durationMultiplier = event.fixedDuration
    ? 1
    : query.conditionDurationMultiplier(name, event.at, stats, event, runtime, trace?.durationContributors);
  const baseDurationMultiplier = event.fixedDuration
    ? 1
    : query.conditionBaseDurationMultiplier(name, event.at, event, runtime);

  if (trace) {
    // Diagnostics reuse the multipliers computed for this application rather than querying again.
    trace.durationMultiplier = durationMultiplier;
    trace.baseDurationMultiplier = baseDurationMultiplier;
  }

  const duration = Math.max(0, event.duration || 0) * baseDurationMultiplier * durationMultiplier;
  return roundEffectDuration(duration);
}

/** Receives the duration facts of one application when a diagnostic caller asks for them. */
export interface Gw2ConditionDurationTrace {
  readonly durationContributors: Gw2ModifierContribution[];
  durationMultiplier?: number;
  baseDurationMultiplier?: number;
}
