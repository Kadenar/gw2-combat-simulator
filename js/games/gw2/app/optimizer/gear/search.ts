import { samplePlayerAttributes } from '#gw2/app/build/attribute-sample.js';
import { optimizerEffectiveDps } from '#gw2/app/optimizer/gear/checkpoints.js';
import type { OptimizerContext } from '#gw2/app/optimizer/gear/context.js';
import { normalizeSimulationSettings } from '#gw2/app/simulation/settings.js';
import type { SimulationSettings } from '#gw2/app/simulation/settings.js';
import type { ProfessionAppState } from '#gw2/app/types.js';
import type { PatchSelection } from '#gw2/integrations/patches/selection.js';
import type { Gw2CanonicalBuild } from '#gw2/platform/builds/types.js';
import { FOOD_NAMES } from '#gw2/platform/equipment/consumables/food.js';
import { UTILITY_NAMES } from '#gw2/platform/equipment/consumables/utilities.js';
import { includedInfusions, INFUSION_STATS } from '#gw2/platform/equipment/gear/infusions.js';
import { PREFIXES } from '#gw2/platform/equipment/gear/prefixes/catalog.js';
import { RUNE_NAMES } from '#gw2/platform/equipment/gear/runes.js';
import { GEAR_SLOTS } from '#gw2/platform/equipment/gear/slots.js';
import { SIGIL_NAMES } from '#gw2/platform/equipment/sigils/catalog.js';
import { canEquipWeaponSigil } from '#gw2/platform/equipment/sigils/loadout.js';
import type { Gw2SimulationResult } from '#gw2/platform/results/types.js';
import type { Gw2Config } from '#gw2/platform/simulation/config.js';
import { simulateGw2 } from '#gw2/platform/simulation/simulate.js';
import { SHARED_SKILL_IDS } from '#gw2/platform/skills/shared-actions.js';
import { SIMULATION_RANDOMNESS_MODES } from '#kernel/core/simulation-random.js';

export interface GearOptimizerSelections {
  prefixes?: string[];
  rune?: string[];
  relic?: string[];
  food?: string[];
  utility?: string[];
  sigils?: string[][][];
  infusionStats?: string[];
  infusionCount?: number;
  locks?: string[];
  forcedSlots?: Record<string, string>;
  minToughness?: number;
  maxToughness?: number;
  minVitality?: number;
  minCritChancePercent?: number;
  minBoonDurationPercent?: number;
  minQuicknessDurationPercent?: number;
  minQuicknessOvercapPercent?: number;
  minAlacrityOvercapPercent?: number;
}

// Overcap uses the rate one ally would receive if the observed casts kept repeating.
export const OPTIMIZER_OVERCAP_REQUIREMENTS = {
  minQuicknessOvercapPercent: 'Minimum quickness overcap (%)',
  minAlacrityOvercapPercent: 'Minimum alacrity overcap (%)'
} as const;

// These limits can reject a candidate before its combat configuration is needed.
const OPTIMIZER_ATTRIBUTE_REQUIREMENTS = {
  minToughness: 'Minimum toughness',
  maxToughness: 'Maximum toughness',
  minBoonDurationPercent: 'Minimum boon duration (%)',
  minQuicknessDurationPercent: 'Minimum quickness duration (%)',
  minVitality: 'Minimum vitality'
} as const;

export const OPTIMIZER_REQUIREMENTS = {
  ...OPTIMIZER_ATTRIBUTE_REQUIREMENTS,
  minCritChancePercent: 'Minimum crit chance (%)',
  ...OPTIMIZER_OVERCAP_REQUIREMENTS
} as const;

export type OptimizerSearchMode = 'fast' | 'two-pass' | 'exact';

/** Both sampled modes refine their best setups in rounds. */
export function isFastOptimizerSearch(mode: OptimizerSearchMode | undefined): boolean {
  return mode === 'fast' || mode === 'two-pass';
}

export interface GearOptimizerRequest {
  readonly gameId: 'gw2';
  readonly contentId: string;
  readonly revision: number;
  readonly build: Gw2CanonicalBuild;
  readonly simulationSettings?: SimulationSettings;
  readonly patch: PatchSelection;
  readonly selections: GearOptimizerSelections;
  readonly limit: number;
  readonly search?: OptimizerSearchMode;
}

export type OptimizerEquipment = Pick<
  Gw2CanonicalBuild,
  | 'gear'
  | 'alternateWeaponPrefixes'
  | 'weaponSigils'
  | 'rune'
  | 'relic'
  | 'food'
  | 'utility'
  | 'infusions'
  | 'includeInfusions'
>;

export interface OptimizerDimension {
  readonly key: string;
  readonly choices: readonly (string | string[] | Gw2CanonicalBuild['infusions'])[];
}

export interface OptimizerSpace {
  readonly request: GearOptimizerRequest;
  /** Captured weapon types and rotation determine usable sets for the entire search. */
  readonly weaponSets: readonly number[];
  readonly dimensions: readonly OptimizerDimension[];
  readonly rawCount: bigint;
}

type OptimizerResultScore = Pick<
  Gw2SimulationResult,
  | 'dps'
  | 'totalDamage'
  | 'effectiveDamage'
  | 'healthCheckpoints'
  | 'strikeDamage'
  | 'conditionDamage'
  | 'rotationEndTime'
  | 'observationEndTime'
  | 'combatEndTime'
  | 'dpsStartTime'
  | 'dpsWindow'
  | 'deathTime'
  | 'lastHitTime'
  | 'warnings'
  | 'sustainedAllyCoverage'
>;

export type OptimizerScore = OptimizerResultScore & { readonly rankingDps: number };

export interface OptimizerCandidate {
  readonly key: string;
  readonly equipment: OptimizerEquipment;
  readonly score: OptimizerScore;
  representedCombinationCount: string;
}

/** Freeze a clone so neither selector edits nor later build mutations alter a captured job. */
function freezeSnapshot<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freezeSnapshot);
    Object.freeze(value);
  }

  return value;
}

/** Capture equipment choices and search mode; every candidate is scored through the rotation boundary. */
export function captureGearOptimizerRequest(
  app: ProfessionAppState,
  selections: GearOptimizerSelections,
  search: OptimizerSearchMode = 'exact'
): GearOptimizerRequest {
  // Encounter inputs cannot be represented by a Golem equipment-search request.
  if (app.workspace?.scenario) throw new Error('Gear Optimizer is available only in Golem.');

  const request: GearOptimizerRequest = structuredClone({
    gameId: 'gw2',
    contentId: app.contentId,
    revision: app.analysis.state.buildRevision,
    build: app.build,
    // Candidate workers reconstruct application input, so carry browser settings outside the build snapshot.
    simulationSettings: normalizeSimulationSettings(app.simulationSettings),
    patch: { id: app.patch.id, values: app.patch.values },
    selections,
    limit: 20,
    search
  });
  // Resolve inherited alternate prefixes before any candidate can change the first set.
  request.build.alternateWeaponPrefixes = [0, 1].map(
    (slot) => request.build.alternateWeaponPrefixes?.[slot] || request.build.gear[`Weapon${slot + 1}`]
  );
  createOptimizerSpace(request, app.adapter);
  return freezeSnapshot(request);
}

/** Validate rather than normalize: a malformed selection must never silently shrink the search. */
function choices(value: string[] | undefined, current: string, names: readonly string[], cap = Infinity): string[] {
  if (
    value !== undefined &&
    (!Array.isArray(value) || value.some((name) => typeof name !== 'string' || !names.includes(name)))
  ) {
    throw new TypeError('Unknown equipment selection.');
  }

  const selected = [...new Set(value?.length ? value : [current])].sort();

  if (selected.length > cap) throw new RangeError(`Select at most ${cap} choices.`);

  if (selected.some((name) => !names.includes(name))) throw new TypeError(`Unknown current equipment: ${current}.`);

  return selected;
}

/** Include alternate gear when combat permits it or authored swaps can use it during preparation. */
export function optimizerWeaponSets(build: Gw2CanonicalBuild, adapter: OptimizerContext): number[] {
  const canSwap = adapter.profession.resolveProfession({
    specialization: adapter.eliteSpecialization(build)
  }).canSwapWeaponSetsInCombat;
  const combatEntry = build.rotation.findIndex((command) => command.type === 'combat-start');
  // Rejected combat inputs cannot make inactive equipment a search dimension.
  const preparation = combatEntry < 0 ? build.rotation : build.rotation.slice(0, combatEntry);
  const hasPreparationSwap = preparation.some(
    (command) => command.type === 'cast' && command.skillId === SHARED_SKILL_IDS.SWAP_WEAPONS
  );

  if (!canSwap && !hasPreparationSwap) return [build.startingWeaponSet === 2 ? 1 : 0];

  return build.alternateWeapons[0] ? [0, 1] : [0];
}

/** Model actual weapon stat budgets; two-handed weapons have one prefix and two sigils. */
export function optimizerSlots(build: Gw2CanonicalBuild, adapter: OptimizerContext): string[] {
  const slots = GEAR_SLOTS.filter((slot) => !slot.startsWith('Weapon'));
  for (const set of optimizerWeaponSets(build, adapter)) {
    const weapons = set === 0 ? build.weapons : build.alternateWeapons;
    slots.push(set === 0 ? 'Weapon1' : 'AlternateWeapon1');

    if (adapter.weaponData[weapons[0]]?.wielding !== '2h') slots.push(set === 0 ? 'Weapon2' : 'AlternateWeapon2');
  }

  return slots;
}

export function createOptimizerSpace(request: GearOptimizerRequest, adapter: OptimizerContext): OptimizerSpace {
  if (request.search !== undefined && request.search !== 'exact' && !isFastOptimizerSearch(request.search))
    throw new TypeError('Invalid optimizer search mode.');

  if (
    request.gameId !== 'gw2' ||
    request.contentId !== adapter.id ||
    !Number.isSafeInteger(request.revision) ||
    request.revision < 0
  ) {
    throw new TypeError('Invalid optimizer identity or revision.');
  }

  if (!Number.isInteger(request.limit) || request.limit < 1 || request.limit > 20)
    throw new RangeError('Invalid result limit.');

  if (request.patch.id !== 'current' && request.patch.id !== adapter.profession.preview?.id)
    throw new TypeError('Unknown patch.');

  const validation = adapter.profession.validateBuild(request.build);

  if (!validation.valid) throw new TypeError(validation.errors.join('\n'));

  const build = request.build;
  const selections = request.selections;

  if (
    !selections ||
    typeof selections !== 'object' ||
    Array.isArray(selections) ||
    Object.keys(selections).some(
      (key) =>
        ![
          'prefixes',
          'rune',
          'relic',
          'food',
          'utility',
          'sigils',
          'infusionStats',
          'infusionCount',
          'locks',
          'forcedSlots',
          ...Object.keys(OPTIMIZER_REQUIREMENTS)
        ].includes(key)
    )
  ) {
    throw new TypeError('Invalid optimizer selections.');
  }

  // Omitted requirements are unrestricted; reject malformed bounds before starting workers.
  for (const key of Object.keys(OPTIMIZER_REQUIREMENTS) as (keyof typeof OPTIMIZER_REQUIREMENTS)[]) {
    const value = selections[key];

    if (
      value !== undefined &&
      (typeof value !== 'number' ||
        !Number.isFinite(value) ||
        value < 0 ||
        ((key.endsWith('DurationPercent') || key === 'minCritChancePercent') && value > 100))
    )
      throw new RangeError(`Invalid ${OPTIMIZER_REQUIREMENTS[key].toLowerCase()}.`);
  }

  if (
    selections.minToughness !== undefined &&
    selections.maxToughness !== undefined &&
    selections.minToughness > selections.maxToughness
  )
    throw new RangeError('Minimum toughness must not exceed maximum toughness.');

  if (
    build.infusions.some((entry) => typeof entry.count !== 'number') ||
    (selections.infusionCount !== undefined && typeof selections.infusionCount !== 'number')
  ) {
    throw new TypeError('Infusion counts must be numbers.');
  }

  const weaponSets = optimizerWeaponSets(build, adapter);
  const slots = optimizerSlots(build, adapter);
  const upgradeKeys = ['rune', 'relic', 'food', 'utility'] as const;
  const sigilKeys = [0, 1].flatMap((set) => [0, 1].map((slot) => `sigil${set + 1}-${slot + 1}`));
  const locks = selections.locks || [];

  if (
    !Array.isArray(locks) ||
    locks.some((key) => ![...slots, ...upgradeKeys, ...sigilKeys, 'infusions'].includes(key))
  )
    throw new TypeError('Unknown equipment lock.');

  // Restrict slot choices at the source so every search and refinement honors forced prefixes.
  const forcedSlots = selections.forcedSlots === undefined ? {} : selections.forcedSlots;

  if (
    !forcedSlots ||
    typeof forcedSlots !== 'object' ||
    Array.isArray(forcedSlots) ||
    Object.entries(forcedSlots).some(
      ([slot, prefix]) => !slots.includes(slot) || typeof prefix !== 'string' || !PREFIXES.includes(prefix)
    )
  )
    throw new TypeError('Invalid forced slot selection.');

  const dimensions: OptimizerDimension[] = [];

  // Validate even locked or unused selectors so misspellings do not disappear from the request.
  if (selections.prefixes !== undefined) choices(selections.prefixes, build.gear.Helm, PREFIXES, 3);

  for (const slot of slots) {
    const current = slot.startsWith('Alternate')
      ? build.alternateWeaponPrefixes[Number(slot.at(-1)) - 1]
      : build.gear[slot];
    const forced = forcedSlots[slot];

    if (forced !== undefined && locks.includes(slot) && forced !== current)
      throw new TypeError(`Forced prefix conflicts with the equipment lock for ${slot}.`);

    dimensions.push({
      key: slot,
      choices: choices(
        forced !== undefined ? [forced] : locks.includes(slot) ? [] : selections.prefixes,
        current,
        PREFIXES,
        3
      )
    });
  }

  for (const key of upgradeKeys) {
    const names =
      key === 'rune' ? RUNE_NAMES : key === 'relic' ? adapter.relicNames : key === 'food' ? FOOD_NAMES : UTILITY_NAMES;
    const selected = choices(
      selections[key],
      build[key],
      ['', ...names],
      key === 'food' || key === 'utility' ? 3 : Infinity
    );
    dimensions.push({ key, choices: locks.includes(key) ? [build[key]] : selected });
  }

  if (
    selections.sigils &&
    (!Array.isArray(selections.sigils) ||
      selections.sigils.length > 2 ||
      selections.sigils.some((set) => !Array.isArray(set) || set.length > 2))
  )
    throw new TypeError('Invalid sigil lists.');

  for (const set of [0, 1]) {
    const lists = [0, 1].map((slot) => {
      const selected = choices(selections.sigils?.[set]?.[slot], build.weaponSigils[set][slot], SIGIL_NAMES);
      return locks.includes(`sigil${set + 1}-${slot + 1}`) ? [build.weaponSigils[set][slot]] : selected;
    });

    if (!weaponSets.includes(set)) {
      if (selections.sigils?.[set]?.some((list) => list.length))
        throw new TypeError(`Weapon set ${set + 1} is not available for this build.`);

      continue;
    }

    const pairs = lists[0].flatMap((first) =>
      lists[1].filter((second) => canEquipWeaponSigil([[first]], 0, 1, second)).map((second) => [first, second])
    );

    if (!pairs.length) throw new TypeError('Sigil lists contain no legal pair.');

    dimensions.push({ key: `sigils${set + 1}`, choices: pairs });
  }

  const currentCount = includedInfusions(build).reduce((sum, infusion) => sum + infusion.count, 0);
  const count = selections.infusionCount ?? currentCount;

  if (!Number.isInteger(count) || count < 0 || count > 18)
    throw new RangeError('Infusion count must be an integer from 0 to 18.');

  const stats = selections.infusionStats || [];

  if (!Array.isArray(stats) || stats.some((stat) => !INFUSION_STATS.includes(stat)) || new Set(stats).size > 2)
    throw new TypeError('Select up to two known infusion stats.');

  const selectedStats = [...new Set(stats)].sort();
  let splits: Gw2CanonicalBuild['infusions'][];

  // Empty stat selections or zero slots remove infusions from unlocked candidates.
  if (!selectedStats.length || count === 0) splits = [[]];
  else if (selectedStats.length === 1) splits = [[{ stat: selectedStats[0], count }]];
  else
    splits = Array.from({ length: count + 1 }, (_, first) =>
      [
        { stat: selectedStats[0], count: first },
        { stat: selectedStats[1], count: count - first }
      ].filter((infusion) => infusion.count > 0)
    );

  // A locked allocation retains both its saved counts and inclusion flag without assigning a new choice.
  if (!locks.includes('infusions')) dimensions.push({ key: 'infusions', choices: splits });

  return {
    request,
    weaponSets,
    dimensions,
    rawCount: optimizerCardinality(dimensions.map((dimension) => BigInt(dimension.choices.length)))
  };
}

export function optimizerCardinality(counts: readonly bigint[]): bigint {
  return counts.reduce((total, count) => total * count, 1n);
}

/** Copy only equipment so Apply cannot overwrite rotation, traits, assumptions, or weapon types. */
export function optimizerEquipment(build: Gw2CanonicalBuild): OptimizerEquipment {
  return structuredClone({
    gear: build.gear,
    alternateWeaponPrefixes: build.alternateWeaponPrefixes,
    weaponSigils: build.weaponSigils,
    rune: build.rune,
    relic: build.relic,
    food: build.food,
    utility: build.utility,
    infusions: build.infusions,
    includeInfusions: build.includeInfusions
  });
}

export function assignOptimizerChoice(
  equipment: OptimizerEquipment,
  key: string,
  value: OptimizerDimension['choices'][number]
): void {
  if (key === 'infusions') {
    equipment.infusions = structuredClone(value as Gw2CanonicalBuild['infusions']);
    equipment.includeInfusions = equipment.infusions.some(({ count }) => count > 0);
  } else if (key.startsWith('sigils')) equipment.weaponSigils[Number(key.at(-1)) - 1] = [...(value as string[])];
  else if (key.startsWith('Alternate')) equipment.alternateWeaponPrefixes[Number(key.at(-1)) - 1] = value as string;
  else if (['rune', 'relic', 'food', 'utility'].includes(key)) equipment[key as 'rune'] = value as string;
  else equipment.gear[key] = value as string;
}

/** Mixed-radix ordinals give the ordinary oracle an independent, exhaustive Cartesian traversal. */
export function ordinaryEquipmentAt(space: OptimizerSpace, ordinal: bigint): OptimizerEquipment {
  if (ordinal < 0n || ordinal >= space.rawCount) throw new RangeError('Candidate ordinal outside search.');

  const equipment = optimizerEquipment(space.request.build);
  for (const dimension of space.dimensions) {
    const radix = BigInt(dimension.choices.length);
    assignOptimizerChoice(equipment, dimension.key, dimension.choices[Number(ordinal % radix)]);
    ordinal /= radix;
  }

  return equipment;
}

/** Bind fixed inputs from the validated space once; each candidate still owns its context and combat simulation. */
export function createOptimizerEvaluator(space: OptimizerSpace, adapter: OptimizerContext) {
  const { request, weaponSets } = space;
  const patch = adapter.profession.resolvePatch(request.patch);
  const settings = normalizeSimulationSettings(request.simulationSettings);
  const limits = request.selections;
  const hasAttributeLimits = (
    Object.keys(OPTIMIZER_ATTRIBUTE_REQUIREMENTS) as (keyof typeof OPTIMIZER_ATTRIBUTE_REQUIREMENTS)[]
  ).some((key) => limits[key] !== undefined);
  function prepare(equipment: OptimizerEquipment): Gw2Config;
  function prepare(equipment: OptimizerEquipment, enforceRequirements: true): Gw2Config | null;
  function prepare(equipment: OptimizerEquipment, enforceRequirements = false): Gw2Config | null {
    // Independent set choices can still conflict across sets; discard them before scoring or applying results.
    if (
      equipment.weaponSigils.some((set, setIndex) =>
        set.some((name, slotIndex) => !canEquipWeaponSigil(equipment.weaponSigils, setIndex, slotIndex, name))
      )
    ) {
      if (enforceRequirements) return null;

      throw new TypeError('Duplicate sigils within a set or multiple stacking sigils across the build.');
    }

    // Each candidate borrows the captured build and computes only the sets required before rejection.
    const build = { ...request.build, ...equipment };
    const context = adapter.createBuildContext({ build, patch, ...settings });

    // Reject candidates using finalized build attributes on every usable set before creating a combat simulation.
    if (enforceRequirements && hasAttributeLimits) {
      for (const set of weaponSets) {
        const attributes = context.attributes(set === 0 ? 1 : 2).attributes;
        const toughness = attributes.Toughness.final;
        const boonDuration = attributes['Boon Duration']?.final || 0;
        const quicknessDuration = boonDuration + (attributes['Quickness Duration']?.final || 0);

        if (
          (limits.minToughness !== undefined && toughness < limits.minToughness) ||
          (limits.maxToughness !== undefined && toughness > limits.maxToughness) ||
          (limits.minVitality !== undefined && attributes.Vitality.final < limits.minVitality) ||
          (limits.minBoonDurationPercent !== undefined &&
            Math.min(100, boonDuration) < limits.minBoonDurationPercent) ||
          (limits.minQuicknessDurationPercent !== undefined &&
            Math.min(100, quicknessDuration) < limits.minQuicknessDurationPercent)
        )
          return null;
      }
    }

    const config = context.simulationConfig();

    if (enforceRequirements && limits.minCritChancePercent !== undefined) {
      // Sample sustained crit at the start of combat. Starting resources and configured boons count.
      // The rotation has not run, so a later Fury grant cannot qualify the gear.
      for (const set of weaponSets) {
        const weaponSet = set === 0 ? 1 : 2;
        const { critical } = samplePlayerAttributes(adapter.profession, { ...config, startingWeaponSet: weaponSet });

        // Equal percentages can differ by a few floating-point bits after combat adds its fractional bonuses.
        if (critical.chance + Number.EPSILON < limits.minCritChancePercent / 100) return null;
      }
    }

    return { ...config, randomness: { ...config.randomness, mode: SIMULATION_RANDOMNESS_MODES.DETERMINISTIC } };
  }

  const evaluate = (equipment: OptimizerEquipment): Gw2SimulationResult =>
    simulateGw2({
      profession: adapter.profession,
      rotation: request.build.rotation,
      config: prepare(equipment),
      collectSustainedBoonCoverage: true,
      observationPolicy: { kind: 'rotation' }
    });
  const score = (equipment: OptimizerEquipment): OptimizerResultScore | null => {
    const config = prepare(equipment, true);

    if (!config) return null;

    return simulateGw2({
      profession: adapter.profession,
      rotation: request.build.rotation,
      config,
      // Unconstrained results also show sustained coverage, without a chart for every candidate.
      collectSustainedBoonCoverage: true,
      observationPolicy: { kind: 'rotation' },
      output: 'score'
    });
  };

  return { prepare, evaluate, score };
}

/** An explicit zero requires full sustained coverage. Missing or incomplete samples cannot qualify. */
export function meetsOptimizerOvercapRequirements(
  score: Pick<OptimizerScore, 'sustainedAllyCoverage'>,
  limits: GearOptimizerSelections
): boolean {
  return (['quickness', 'alacrity'] as const).every((kind) => {
    const minimum = kind === 'quickness' ? limits.minQuicknessOvercapPercent : limits.minAlacrityOvercapPercent;
    const coverage = score.sustainedAllyCoverage?.[kind];
    return minimum === undefined || (coverage != null && coverage >= 100 + minimum);
  });
}

/** Retain just ranking fields and reject invalid arithmetic instead of treating errors as zero damage. */
export function optimizerScore(result: OptimizerResultScore): OptimizerScore {
  // Skipped casts remain warnings: baseline and detailed verification must accept the same outcomes as candidate scoring.
  const {
    dps,
    totalDamage,
    effectiveDamage,
    healthCheckpoints,
    strikeDamage,
    conditionDamage,
    rotationEndTime,
    observationEndTime,
    combatEndTime,
    dpsStartTime,
    dpsWindow,
    deathTime,
    lastHitTime,
    warnings,
    sustainedAllyCoverage
  } = result;

  if (
    [
      dps,
      totalDamage,
      effectiveDamage,
      strikeDamage,
      conditionDamage,
      rotationEndTime,
      observationEndTime,
      combatEndTime,
      dpsStartTime,
      dpsWindow,
      deathTime,
      lastHitTime
    ].some((value) => value !== null && !Number.isFinite(value))
  )
    throw new TypeError('Optimizer simulation produced a non-finite score.');

  if (
    sustainedAllyCoverage &&
    Object.values(sustainedAllyCoverage).some((value) => value !== null && (!Number.isFinite(value) || value < 0))
  )
    throw new TypeError('Optimizer simulation produced invalid sustained boon coverage.');

  return {
    ...(sustainedAllyCoverage ? { sustainedAllyCoverage: { ...sustainedAllyCoverage } } : {}),
    dps,
    totalDamage,
    effectiveDamage,
    healthCheckpoints: healthCheckpoints?.map((point) => ({ ...point })) ?? null,
    rankingDps: optimizerEffectiveDps(result),
    strikeDamage,
    conditionDamage,
    rotationEndTime,
    observationEndTime,
    combatEndTime,
    dpsStartTime,
    dpsWindow,
    deathTime,
    lastHitTime,
    warnings: warnings.map((warning) => ({ ...warning }))
  };
}

export function compareOptimizerCandidates(a: OptimizerCandidate, b: OptimizerCandidate): number {
  // Rank by final effective DPS; checkpoint values remain available for inspection.
  return b.score.rankingDps - a.score.rankingDps || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

export function retainOptimizerCandidate(
  winners: OptimizerCandidate[],
  candidate: OptimizerCandidate,
  limit = 20
): void {
  const previous = winners.find((winner) => winner.key === candidate.key);

  if (previous) {
    previous.representedCombinationCount = (
      BigInt(previous.representedCombinationCount) + BigInt(candidate.representedCombinationCount)
    ).toString();

    // Completion order must not choose a different representative for an equal combat vector.
    if (JSON.stringify(candidate.equipment) < JSON.stringify(previous.equipment)) {
      Object.assign(previous, { equipment: candidate.equipment });
    }

    return;
  }

  winners.push(candidate);
  winners.sort(compareOptimizerCandidates);

  if (winners.length > limit) winners.pop();
}

/** A fast/full discrepancy fails the entire search; reranking finalists cannot recover a discarded winner. */
export function verifyOptimizerScore(expected: OptimizerScore, actual: OptimizerScore): void {
  for (const key of Object.keys(expected) as (keyof OptimizerScore)[]) {
    if (JSON.stringify(expected[key]) !== JSON.stringify(actual[key]))
      throw new Error(`Optimizer correctness failure: ${key} differs during detailed verification.`);
  }
}

const optimizerApplications = new WeakMap<
  ProfessionAppState,
  { request: GearOptimizerRequest; revision: number; candidate: OptimizerCandidate }
>();

/** Only this search's own Apply operations advance its accepted revision; unrelated edits still invalidate results. */
export function isOptimizerRequestCurrent(app: ProfessionAppState, request: GearOptimizerRequest): boolean {
  if (app.workspace?.scenario) return false;

  const applied = optimizerApplications.get(app);
  const revision = applied?.request === request ? applied.revision : request.revision;
  return (
    app.analysis.state.buildRevision === revision &&
    app.contentId === request.contentId &&
    app.patch.id === request.patch.id
  );
}

/** The pinned comparison follows the last applied result without modifying the immutable search snapshot. */
export function optimizerAppliedCandidate(
  app: ProfessionAppState,
  request: GearOptimizerRequest
): OptimizerCandidate | null {
  const applied = optimizerApplications.get(app);
  return applied?.request === request && isOptimizerRequestCurrent(app, request) ? applied.candidate : null;
}

/** Apply through normal persistence, then accept the resulting revision so other results can be tried. */
export function applyOptimizerCandidate(
  app: ProfessionAppState,
  request: GearOptimizerRequest,
  candidate: OptimizerCandidate
): void {
  if (!isOptimizerRequestCurrent(app, request)) throw new Error('This optimizer result is stale. Run a new search.');

  Object.assign(app.build, structuredClone(candidate.equipment));
  app.changed();
  optimizerApplications.set(app, { request, revision: app.analysis.state.buildRevision, candidate });
}
