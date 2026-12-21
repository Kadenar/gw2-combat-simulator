/** Count completed simulations and their warnings even when sustained coverage falls below the minimum. */
import {
  createOptimizerResultGroups,
  optimizerEquipmentIdentity,
  retainOptimizerGroup,
  type OptimizerGroupedFilter
} from '#gw2/app/optimizer/gear/candidate-results.js';
import type { OptimizerContext } from '#gw2/app/optimizer/gear/context.js';
import {
  assignOptimizerChoice,
  createOptimizerEvaluator,
  createOptimizerSpace,
  meetsOptimizerOvercapRequirements,
  optimizerCardinality,
  optimizerEquipment,
  optimizerScore,
  retainOptimizerCandidate,
  type GearOptimizerRequest,
  type OptimizerCandidate,
  type OptimizerDimension,
  type OptimizerEquipment,
  type OptimizerSpace
} from '#gw2/app/optimizer/gear/search.js';
import { PRIMARY_ATTRIBUTES } from '#gw2/platform/attributes/calculation.js';
import { INFUSION_BONUS } from '#gw2/platform/equipment/gear/infusions.js';
import { GEAR_STATS } from '#gw2/platform/equipment/gear/prefixes/data.js';
import { RUNE_DATA } from '#gw2/platform/equipment/gear/runes.js';
import { formatSimulationDiagnostic } from '#gw2/platform/results/diagnostics.js';

const stats = GEAR_STATS as Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, number>>>>>>;
const MAX_OPTIMIZER_STAT_TOTALS = 100_000;

export interface GroupedOptimizerSpace {
  readonly ordinary: OptimizerSpace;
  readonly statDimensions: readonly OptimizerDimension[];
  readonly totals: readonly { encodedChoiceIndices: string; representedCombinationCount: bigint }[];
  readonly upgrades: readonly OptimizerDimension[];
  readonly count: bigint;
}

const runes = RUNE_DATA as Readonly<
  Record<string, { stats: Readonly<Record<string, number>>; durations: Readonly<Record<string, number>> }>
>;
const runeDurations = [...new Set(Object.values(runes).flatMap((rune) => Object.keys(rune.durations)))].sort();

/** Gear, runes and infusions share the conversion pool; preserve every primary and rune duration on usable sets. */
function contribution(
  key: string,
  value: OptimizerDimension['choices'][number],
  space: OptimizerSpace,
  adapter: OptimizerContext
): number[] {
  const alternate = key.startsWith('Alternate');
  const statSlot = alternate ? key.slice('Alternate'.length) : key;
  const weapons = alternate ? space.request.build.alternateWeapons : space.request.build.weapons;
  const effective = statSlot === 'Weapon1' && adapter.weaponData[weapons[0]]?.wielding === '2h' ? 'Weapon2H' : statSlot;
  const attributes = key === 'rune' ? runes[value as string]?.stats : stats[value as string]?.[effective];
  const primary = PRIMARY_ATTRIBUTES.map((name) =>
    key === 'infusions'
      ? (value as OptimizerEquipment['infusions']).reduce(
          (sum, infusion) => sum + (infusion.stat === name ? infusion.count * INFUSION_BONUS : 0),
          0
        )
      : attributes?.[name] || 0
  );
  const vectors = space.weaponSets.flatMap((set) => {
    const included = alternate ? set === 1 : !key.includes('Weapon') || set === 0;
    return included ? primary : primary.map(() => 0);
  });
  return [
    ...vectors,
    ...runeDurations.map((name) => (key === 'rune' ? runes[value as string]?.durations[name] || 0 : 0))
  ];
}

/**
 * Merge equal integer totals after each slot, retaining coverage and the smallest representative assignment.
 * A smaller totalLimit lets tests exercise the production memory rejection without allocating 100,000 totals.
 */
export function groupOptimizerSpace(
  ordinary: OptimizerSpace,
  adapter: OptimizerContext,
  totalLimit = MAX_OPTIMIZER_STAT_TOTALS
): GroupedOptimizerSpace {
  if (!Number.isSafeInteger(totalLimit) || totalLimit < 1 || totalLimit > MAX_OPTIMIZER_STAT_TOTALS)
    throw new RangeError('Invalid optimizer preparation limit.');

  // Follow the equipment object's serialization order so ties preserve the ordinary oracle's representative.
  const slotOrder = [
    ...Object.keys(ordinary.request.build.gear),
    'AlternateWeapon1',
    'AlternateWeapon2',
    'rune',
    'infusions'
  ];
  const statDimensions = ordinary.dimensions
    .filter(({ key }) => slotOrder.includes(key))
    .sort((a, b) => slotOrder.indexOf(a.key) - slotOrder.indexOf(b.key))
    .map((dimension) => ({
      ...dimension,
      choices: [...dimension.choices].sort((a, b) =>
        JSON.stringify(a) < JSON.stringify(b) ? -1 : JSON.stringify(a) > JSON.stringify(b) ? 1 : 0
      )
    }));
  const contributions = statDimensions.map((dimension) =>
    dimension.choices.map((value) => contribution(dimension.key, value, ordinary, adapter))
  );
  // Constant attributes cannot distinguish candidates; compact keys and choice-index paths avoid storing full builds.
  const varying = Array.from({ length: contributions[0][0].length }, (_, i) => i).filter((i) =>
    contributions.some((choices) => choices.some((choice) => choice[i] !== choices[0][i]))
  );
  let totals = new Map<string, { encodedChoiceIndices: string; representedCombinationCount: bigint }>([
    [varying.map(() => 0).join(','), { encodedChoiceIndices: '', representedCombinationCount: 1n }]
  ]);
  for (const choices of contributions) {
    if (choices.length === 1) {
      for (const total of totals.values()) total.encodedChoiceIndices += String.fromCharCode(0);
      continue;
    }

    const next: typeof totals = new Map();
    for (const [key, total] of totals) {
      const vector = key ? key.split(',').map(Number) : [];
      choices.forEach((addition, index) => {
        const key = varying.map((attribute, i) => vector[i] + addition[attribute]).join(',');
        const encodedChoiceIndices = total.encodedChoiceIndices + String.fromCharCode(index);
        const previous = next.get(key);

        if (previous) {
          previous.representedCombinationCount += total.representedCombinationCount;

          if (encodedChoiceIndices < previous.encodedChoiceIndices)
            previous.encodedChoiceIndices = encodedChoiceIndices;
        } else {
          // Abort before allocating an unbounded index; a memory-limited search must never claim complete coverage.
          if (next.size >= totalLimit)
            throw new RangeError(
              'This search exceeds the preparation memory limit. Reduce prefix or infusion choices.'
            );

          next.set(key, { encodedChoiceIndices, representedCombinationCount: total.representedCombinationCount });
        }
      });
    }

    totals = next;
  }

  // Foods, utilities, relics and ordered sigils retain their identities because their behavior can differ.
  const upgrades = ordinary.dimensions.filter(({ key }) => !slotOrder.includes(key));
  return {
    ordinary,
    statDimensions,
    totals: [...totals.values()],
    upgrades,
    count: BigInt(totals.size) * optimizerCardinality(upgrades.map(({ choices }) => BigInt(choices.length)))
  };
}

/** Each ordinal selects a unique stat total and upgrade tuple, allowing disjoint work across the worker pool. */
export function groupedEquipmentAt(
  space: GroupedOptimizerSpace,
  ordinal: bigint
): { equipment: OptimizerEquipment; representedCombinationCount: bigint } {
  if (ordinal < 0n || ordinal >= space.count) throw new RangeError('Candidate ordinal outside grouped search.');

  const equipment = optimizerEquipment(space.ordinary.request.build);
  const radix = BigInt(space.totals.length);
  const total = space.totals[Number(ordinal % radix)];
  ordinal /= radix;
  space.statDimensions.forEach((dimension, index) =>
    assignOptimizerChoice(equipment, dimension.key, dimension.choices[total.encodedChoiceIndices.charCodeAt(index)])
  );
  for (const dimension of space.upgrades) {
    const radix = BigInt(dimension.choices.length);
    assignOptimizerChoice(equipment, dimension.key, dimension.choices[Number(ordinal % radix)]);
    ordinal /= radix;
  }

  return { equipment, representedCombinationCount: total.representedCombinationCount };
}

/** Compare combined converted stats and rune durations while retaining independent proc and consumable identities. */
export function optimizerEquivalenceKey(
  equipment: OptimizerEquipment,
  space: OptimizerSpace,
  adapter: OptimizerContext
): string {
  let vector: number[] = [];
  for (const dimension of space.dimensions) {
    const key = dimension.key;
    const value =
      key === 'rune' || key === 'infusions'
        ? equipment[key]
        : key.startsWith('Alternate')
          ? equipment.alternateWeaponPrefixes[Number(key.at(-1)) - 1]
          : equipment.gear[key];

    if (value === undefined) continue;

    const addition = contribution(key, value, space, adapter);
    vector = addition.map((value, index) => value + (vector[index] || 0));
  }

  return JSON.stringify([
    vector,
    equipment.relic,
    equipment.food,
    equipment.utility,
    space.weaponSets.map((set) => equipment.weaponSigils[set])
  ]);
}

export type OptimizerRangeProgress = (
  completed: bigint,
  representedCombinationCount: bigint,
  simulations: bigint
) => void;

/** Unique ordinals belong to one worker range, so no score cache or repeat simulations are needed. */
export function createGroupedOptimizer(request: GearOptimizerRequest, adapter: OptimizerContext) {
  const ordinary = createOptimizerSpace(request, adapter);
  // ponytail: workers rebuild this index; share a packed index if preparation becomes the bottleneck.
  const space = groupOptimizerSpace(ordinary, adapter);
  const evaluator = createOptimizerEvaluator(ordinary, adapter);
  const scoreRange = createOptimizerRangeScorer(ordinary, adapter, evaluator);
  const evaluateRange = (start: bigint, end: bigint, onProgress?: OptimizerRangeProgress) => {
    if (start < 0n || end > space.count || end <= start) throw new RangeError('Invalid optimizer chunk.');

    return scoreRange(start, end, (ordinal) => groupedEquipmentAt(space, ordinal), onProgress);
  };

  return { space, evaluator, evaluateRange };
}

/** Bind request-wide display identities once; each chunk retains independent results and progress counters. */
export function createOptimizerRangeScorer(
  ordinary: OptimizerSpace,
  adapter: OptimizerContext,
  evaluator: ReturnType<typeof createOptimizerEvaluator>
) {
  const equippedIdentity = optimizerEquipmentIdentity(optimizerEquipment(ordinary.request.build));
  const sets = ordinary.weaponSets;
  // Equal-stat rune names still need separate display groups even though they share a combat simulation.
  const runeAliases = new Map<string, string[]>();
  for (const rune of ordinary.dimensions.find(({ key }) => key === 'rune')!.choices as readonly string[]) {
    const key = JSON.stringify(contribution('rune', rune, ordinary, adapter));
    runeAliases.set(key, [...(runeAliases.get(key) || []), rune]);
  }

  const aliasesByRune = new Map<string, readonly string[]>();
  for (const aliases of runeAliases.values()) for (const rune of aliases) aliasesByRune.set(rune, aliases);

  return (
    start: bigint,
    end: bigint,
    equipmentAt: (ordinal: bigint) => { equipment: OptimizerEquipment; representedCombinationCount: bigint },
    onProgress?: OptimizerRangeProgress
  ) => {
    const winners: OptimizerCandidate[] = [];
    const groups = createOptimizerResultGroups();

    let representedCombinationCount = 0n;
    let simulations = 0n;
    const warnings = new Map<string, number>();
    for (let ordinal = start; ordinal < end; ordinal++) {
      const candidate = equipmentAt(ordinal);
      // Rejected assignments still count toward coverage but never run combat or enter result groups.
      representedCombinationCount += candidate.representedCombinationCount;
      const result = evaluator.score(candidate.equipment);

      if (!result) {
        onProgress?.(ordinal - start + 1n, representedCombinationCount, simulations);
        continue;
      }

      const key = optimizerEquivalenceKey(candidate.equipment, ordinary, adapter);
      const score = optimizerScore(result);
      simulations++;

      // Worker progress aggregates display text; the timestamp keeps distinct failures in separate categories.
      for (const warning of score.warnings.map(formatSimulationDiagnostic)) {
        const category =
          warnings.has(warning) || warnings.size < 32 ? warning : 'Additional warnings (see retained candidates)';
        warnings.set(category, (warnings.get(category) || 0) + 1);
      }

      if (!meetsOptimizerOvercapRequirements(score, ordinary.request.selections)) {
        onProgress?.(ordinal - start + 1n, representedCombinationCount, simulations);
        continue;
      }

      retainOptimizerCandidate(
        winners,
        {
          key,
          equipment: candidate.equipment,
          score,
          representedCombinationCount: candidate.representedCombinationCount.toString()
        },
        ordinary.request.limit
      );
      for (const rune of aliasesByRune.get(candidate.equipment.rune)!) {
        const result = {
          key,
          equipment: { ...candidate.equipment, rune },
          score,
          representedCombinationCount: candidate.representedCombinationCount.toString()
        };

        // The pinned row owns the equipped setup; keep the strongest alternative for each display group.
        if (optimizerEquipmentIdentity(result.equipment) === equippedIdentity) continue;

        for (const filter of Object.keys(groups) as OptimizerGroupedFilter[])
          retainOptimizerGroup(groups[filter], result, filter, sets);
      }

      // Report finished candidates even while a large range is still being scored.
      onProgress?.(ordinal - start + 1n, representedCombinationCount, simulations);
    }

    return {
      completed: (end - start).toString(),
      winners,
      groups,
      representedCombinationCount: representedCombinationCount.toString(),
      simulations: simulations.toString(),
      warnings: [...warnings]
    };
  };
}
