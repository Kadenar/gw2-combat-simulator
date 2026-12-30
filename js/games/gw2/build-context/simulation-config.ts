import { fractalAttributeSeed } from '@kadenar/gw2-build-calculator/attributes';
import type { Gw2AttributeSeed } from '@kadenar/gw2-build-calculator/attributes';
import { weaponSigilsForSet } from '@kadenar/gw2-build-calculator/equipment';

import { fractalDamageModifiers } from '#gw2/build-context/fractal-buffs.js';
import type { BuildContextInput, ProfessionModifier } from '#gw2/build-context/types.js';
import { assumptionControlsForSpecialization } from '#gw2/platform/builds/assumptions.js';
import { normalizeProcRateOverrides } from '#gw2/platform/builds/proc-rates.js';
import { simulationRandomnessFromAssumptions } from '#gw2/platform/builds/randomness-assumptions.js';
import type { ProfessionAssumptionControl, ProfessionBuildAssumptions } from '#gw2/platform/builds/types.js';
import { normalizeConditionTickOffsetMs } from '#gw2/platform/combat/condition-clock.js';
import { normalizeCriticalDamageMode } from '#gw2/platform/combat/critical-damage-mode.js';
import { BOON, CONDITION } from '#gw2/platform/constants.js';
import { THORNS_MAX_STACKS } from '#gw2/platform/equipment/relics/rules/thorns.js';
import { aggregateSigilSet } from '#gw2/platform/equipment/sigils/loadout.js';
import { normalizeTransitionDelays } from '#gw2/platform/execution/transition-lockouts.js';
import type { Gw2Config } from '#gw2/platform/simulation/config.js';
import type { SkillId } from '#gw2/platform/skills/types.js';
import { boundedInteger, boundedNumber } from '#kernel/core/numeric.js';
import { SIMULATION_RANDOMNESS_MODES } from '#kernel/core/simulation-random.js';

interface SimulationConfigOptions extends Omit<BuildContextInput, 'patch'> {
  readonly patchId: string;
  readonly attributeSeeds: readonly [Gw2AttributeSeed, Gw2AttributeSeed];
  readonly specialization: string;
  readonly disabled?: ProfessionModifier;
  readonly selectedSkillIds: readonly SkillId[];
  readonly selectedTraitIds: readonly SkillId[];
  readonly assumptionControls: readonly ProfessionAssumptionControl[];
}

/** Keep baseline and modifier comparisons stable while preserving all other simulation settings. */
export function deterministicSimulationConfig(config: Gw2Config): Gw2Config {
  return config.randomness?.mode === SIMULATION_RANDOMNESS_MODES.STOCHASTIC
    ? { ...config, randomness: { ...config.randomness, mode: SIMULATION_RANDOMNESS_MODES.DETERMINISTIC } }
    : config;
}

/** Copy the numeric seed graph without serializing newly assembled config branches on every candidate. */
function snapshotSeed(seed: Gw2AttributeSeed): Gw2AttributeSeed {
  const totals = seed.commonTotals;
  return {
    commonTotals: {
      ...totals,
      ...(totals.boonDurationBonuses ? { boonDurationBonuses: { ...totals.boonDurationBonuses } } : {}),
      ...(totals.conditionDurationBonuses ? { conditionDurationBonuses: { ...totals.conditionDurationBonuses } } : {})
    },
    conversionPool: { ...seed.conversionPool },
    conversions: seed.conversions.map((conversion) => ({ ...conversion })),
    sources: Object.fromEntries(Object.entries(seed.sources).map(([name, source]) => [name, { ...source }]))
  };
}

/**
 * Assembles common equipment, boon, target, weapon, and stat simulation input.
 * Profession adapters supply specialization, traits, and resource semantics.
 */
export function createGw2SimulationConfig({
  build,
  patchId,
  transitionDelays,
  conditionTickOffsetMs,
  selectedSkillIds,
  assumptionControls,
  attributeSeeds,
  specialization,
  disabled,
  selectedTraitIds
}: SimulationConfigOptions): Gw2Config {
  const assumptions = build.assumptions as ProfessionBuildAssumptions;
  const targetSkillActivationsPerSecond = Math.max(0, Number(assumptions.targetSkillActivationsPerSecond) || 0);
  const alliedPlayerCount = boundedInteger(assumptions.alliedPlayerCount || 0, 0, 0, 4);
  const targetConditions = { ...(assumptions.targetConditions || {}) };
  const targetHealth = Math.max(0, Number(build.targetHealth) || 0);
  const startingHealthFraction = boundedNumber(Number(build.targetStartingHealthPercent ?? 100) / 100, 1, 0, 1);

  if (disabled?.type === 'Target' && disabled.name === CONDITION.VULNERABILITY) {
    delete targetConditions.Vulnerability;
  }

  const sigilSets = [1, 2]
    .map((setNumber) => weaponSigilsForSet(build, setNumber))
    .map((names) => (disabled?.type === 'Sigil' ? names.filter((name) => name !== disabled.name) : names))
    .map(aggregateSigilSet);
  // Equipment and fractal seeds cross the worker boundary; the selected runtime evaluates profession bonuses.
  const attributeInputs = {
    weaponSets: [
      snapshotSeed(fractalAttributeSeed(attributeSeeds[0], assumptions.fractal)),
      snapshotSeed(fractalAttributeSeed(attributeSeeds[1], assumptions.fractal))
    ] as const
  };
  const professionAssumptionControls = assumptionControlsForSpecialization(assumptionControls, specialization);

  // Saved fractal assumptions reach every worker through the common seeds and player damage channels.
  const fractalModifiers = fractalDamageModifiers(assumptions.fractal);
  return {
    patchId,
    ...(fractalModifiers ? { modifiers: fractalModifiers } : {}),
    // Carry build-local rates into workers and every comparison/optimization request.
    procRateOverrides: normalizeProcRateOverrides(assumptions.procRateOverrides),
    // Snapshot explicit timing preferences for workers, comparisons, and optimizer candidates.
    transitionDelays: normalizeTransitionDelays(transitionDelays),
    conditionTickOffsetMs: normalizeConditionTickOffsetMs(conditionTickOffsetMs),
    specialization,
    selectedTraitIds: [...selectedTraitIds],
    // Removing a skill for contribution analysis also removes its intrinsic passives from every actor.
    selectedSkillIds: [...selectedSkillIds],
    primaryWeapon: build.weapons[0],
    secondaryWeapon: build.weapons[1],
    weaponSet2Primary: build.alternateWeapons[0],
    weaponSet2Secondary: build.alternateWeapons[1],
    startingWeaponSet: build.startingWeaponSet === 2 ? 2 : 1,
    randomness: { ...simulationRandomnessFromAssumptions(assumptions) },
    criticalDamageMode: normalizeCriticalDamageMode(assumptions.criticalDamageMode),
    professionAssumptions: structuredClone(
      Object.fromEntries(
        professionAssumptionControls.map((control) => [control.key, assumptions[control.key] ?? control.defaultValue])
      )
    ),
    attributeInputs,
    sigilSets,
    relic: disabled?.type === 'Relic' ? '' : build.relic,
    // Share the build's opening Thorns state with main runs, workers, and optimizer candidates.
    initialThornsStacks: boundedInteger(build.initialThornsStacks, 0, 0, THORNS_MAX_STACKS),
    // Temporary relic selections travel with every simulation of this build, including optimizer candidates.
    food: disabled?.type === 'Food' ? '' : build.food,
    // Preserve damage-only utilities and allow contribution comparisons to remove their effect.
    utility: disabled?.type === 'Utility' ? '' : build.utility,
    timeOfDay: assumptions.timeOfDay === 'night' ? 'night' : 'day',
    boons: {
      might: disabled?.type === 'Boon' && disabled.boonId === BOON.MIGHT ? 0 : Number(assumptions.might || 0),
      fury: disabled?.type === 'Boon' && disabled.boonId === BOON.FURY ? false : Boolean(assumptions.fury),
      // Console timing boons are permanent, even when a build bypasses application loading.
      quickness: true,
      alacrity: true,
      protection: Boolean(assumptions.protection),
      resolution:
        disabled?.type === 'Boon' && disabled.boonId === BOON.RESOLUTION ? false : Boolean(assumptions.resolution),
      regeneration: Boolean(assumptions.regeneration),
      swiftness: Boolean(assumptions.swiftness),
      vigor: Boolean(assumptions.vigor),
      aegis: Boolean(assumptions.aegis)
    },
    sharePlayerBoonsWithSummons: assumptions.sharePlayerBoonsWithSummons !== false,
    allies: {
      count: alliedPlayerCount,
      // Model each ally attacking every 520 ms so shared effects use the agreed attack cadence.
      strikesPerSecond: 1000 / 520
    },
    target: {
      armor: build.targetArmor,
      health: targetHealth,
      startingHealthFraction,
      // Unbounded targets hold the chosen percentage so health-gated modifiers use the saved setting.
      ...(targetHealth === 0 ? { fixedHealthFraction: startingHealthFraction } : {}),
      // Existing professions retain the historical defiant-golem default.
      // Defiant doubles as the positional proxy: a defiant golem never rotates,
      // so flanking/behind bonuses always apply and need no separate control.
      defiant: Boolean(assumptions.targetDefiant ?? true),
      conditions: targetConditions,
      moving: Boolean(assumptions.targetMoving),
      activatingSkills: targetSkillActivationsPerSecond > 0,
      confusionActivationsPerSecond: targetSkillActivationsPerSecond
    }
  };
}
