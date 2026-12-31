/** Decode saved exports before creating combat state. Keep editor events and icons out of JSON reports. */
import { prepareSavedSimulation } from '../../../js/games/gw2/build-context/prepare.js';
import {
  readRotationConditionTickOffset,
  readRotationTransitionDelays
} from '../../../js/games/gw2/build-context/timing.js';
import type { BuildContextFactory, BuildContextProfession } from '../../../js/games/gw2/build-context/types.js';
import { currentPatch } from '../../../js/games/gw2/integrations/patches/selection.js';
import { normalizeRotation, validateRotationCommand } from '../../../js/games/gw2/platform/builds/rotation.js';
import type { Gw2BuildCodec, Gw2CanonicalBuild } from '../../../js/games/gw2/platform/builds/types.js';
import { normalizeTransitionDelays } from '../../../js/games/gw2/platform/execution/transition-lockouts.js';
import type {
  AnyNativeModule,
  NativeProfessionContract
} from '../../../js/games/gw2/platform/profession-definition/module-types.js';
import { simulateGw2 } from '../../../js/games/gw2/platform/simulation/simulate.js';
import { isRecord } from '../../../js/kernel/core/objects.js';
import { normalizeSimulationRandomness } from '../../../js/kernel/core/simulation-random.js';
import { SimulationInputError } from './errors.js';
import type { ProfessionId, SimulationReport, SimulationScore } from './index.js';

declare const __SIMULATOR_VERSION__: string;

/** A profession supplies its own codec and mapping without loading browser or preview bindings. */
export interface SimulationModule {
  readonly combat: Pick<
    NativeProfessionContract<readonly [AnyNativeModule<'Core'>, ...AnyNativeModule[]]>,
    'catalog' | 'attributeContributions' | 'nativeDefinition' | 'validateBuild' | 'runtimeFor'
  >;
  readonly bindContext: (profession: Pick<BuildContextProfession, 'attributeContributions'>) => BuildContextFactory;
  readonly toApplicationBuild: Gw2BuildCodec['toApplicationBuild'];
}

/** Migration resolves retired IDs. Check the resulting commands and locate any the editor skipped. */
function checkRotation(saved: unknown, build: Readonly<Gw2CanonicalBuild>, combat: SimulationModule['combat']) {
  if (!Array.isArray(saved)) throw new SimulationInputError('invalid-rotation', 'Expected rotation commands.');

  if (build.rotation.length !== saved.length) {
    for (const [index, command] of saved.entries()) {
      try {
        normalizeRotation([command], combat.catalog, { strict: true });
      } catch (error) {
        throw new SimulationInputError(
          'invalid-rotation',
          error instanceof Error ? error.message : String(error),
          index
        );
      }
    }

    throw new SimulationInputError('invalid-rotation', 'The build contains unreadable rotation commands.');
  }

  for (const [index, command] of build.rotation.entries()) {
    const errors = validateRotationCommand(command, combat.catalog, { requireKnownSkill: true });

    if (errors.length) throw new SimulationInputError('invalid-rotation', errors.join(' '), index);
  }
}

/** Site exports list all of this equipment. A save that omits some still runs, so the caller needs to know. */
const EQUIPMENT_LABELS = {
  alternateWeapons: 'second weapon set',
  weaponSigils: 'sigils',
  rune: 'rune',
  relic: 'relic',
  food: 'food',
  utility: 'utility',
  infusions: 'infusions',
  jadeBotCore: 'jade bot core'
};

/** Leave out rows that cannot affect the score, so repairing them does not raise a warning. */
function scoredEquipment(saved: Readonly<Record<string, unknown>>, build: Readonly<Gw2CanonicalBuild>) {
  const { infusions, weaponSigils } = saved;
  return {
    ...(Array.isArray(infusions)
      ? { infusions: infusions.filter((row: unknown) => !isRecord(row) || row.count !== 0) }
      : {}),
    // Sigils on a second set without a weapon never activate.
    ...(Array.isArray(weaponSigils) && !build.alternateWeapons[0]
      ? { weaponSigils: [weaponSigils[0], build.weaponSigils[1]] }
      : {})
  };
}

/** Editors merge repeated infusion rows and omit unused slots. Only changed allocations affect the score. */
function changedInfusions(saved: unknown, build: Readonly<Gw2CanonicalBuild>): boolean {
  if (!Array.isArray(saved)) return false;

  const remaining = new Map(build.infusions.map(({ stat, count }) => [stat, count]));
  for (const { stat, count } of saved) remaining.set(stat, (remaining.get(stat) ?? 0) - count);
  return [...remaining.values()].some((count) => count !== 0);
}

function prepare({ combat, bindContext, toApplicationBuild }: SimulationModule, saved: Record<string, unknown>) {
  const { transitionDelays: _delays, conditionTickOffsetMs: _offset, ...input } = saved;

  if (
    !Number.isInteger(input.schemaVersion) ||
    !isRecord(input.gear) ||
    !Object.keys(input.gear).length ||
    !Array.isArray(input.specializations) ||
    !input.specializations.length ||
    !Array.isArray(input.weapons) ||
    !input.weapons.length ||
    !isRecord(input.assumptions)
  ) {
    throw new SimulationInputError(
      'invalid-build',
      'Expected a saved build with equipment, specializations and assumptions.'
    );
  }

  if (!Array.isArray(input.rotation) || !input.rotation.length)
    throw new SimulationInputError('invalid-rotation', 'A non-empty rotation is required.');

  let delays, offset;
  try {
    delays = readRotationTransitionDelays(saved) ?? normalizeTransitionDelays(null);
    offset = readRotationConditionTickOffset(saved) ?? 0;
  } catch (error) {
    throw new SimulationInputError('invalid-timing', error instanceof Error ? error.message : String(error));
  }

  const assumptions = input.assumptions;
  const warnings: { message: string }[] = [];
  let build;
  try {
    build = toApplicationBuild(input, {
      checkSaved(submitted, canonical) {
        checkRotation(submitted.rotation, canonical, combat);
        const missing = Object.entries(EQUIPMENT_LABELS).flatMap(([field, label]) =>
          Object.hasOwn(submitted, field) ? [] : [label]
        );

        if (missing.length)
          warnings.push({ message: 'The simulator used default equipment for: ' + missing.join(', ') + '.' });

        // Preserve defaults for omitted fields but validate every supplied choice before accepting a score.
        const choices = {
          ...canonical,
          ...submitted,
          ...scoredEquipment(submitted, canonical),
          assumptions: { ...canonical.assumptions, ...assumptions },
          rotation: []
        };
        const checked = combat.validateBuild(choices);

        if (checked.valid) {
          if (changedInfusions(submitted.infusions, canonical))
            warnings.push({ message: 'The simulator adjusted the saved infusion allocation.' });

          return;
        }

        // Sigil and infusion allocations have shared repair rules. Surface those corrections to the caller.
        const repaired = combat.validateBuild({
          ...choices,
          weaponSigils: canonical.weaponSigils,
          infusions: canonical.infusions
        });

        if (!repaired.valid) throw new TypeError(repaired.errors.join(' '));

        for (const error of checked.errors) warnings.push({ message: 'Adjusted equipment. ' + error });
      }
    });
    const checked = combat.validateBuild(build);

    if (!checked.valid) throw new TypeError(checked.errors.join(' '));
  } catch (error) {
    if (error instanceof SimulationInputError) throw error;

    throw new SimulationInputError('invalid-build', error instanceof Error ? error.message : String(error));
  }

  // Application builds always enable these timing boons, even if a saved export disables them.
  for (const boon of ['quickness', 'alacrity'] as const) {
    if (assumptions[boon] === false && build.assumptions[boon])
      warnings.push({ message: 'The simulator enabled ' + boon + ' for this run.' });
  }

  return {
    warnings,
    inputs: prepareSavedSimulation(
      bindContext(combat),
      build,
      currentPatch(combat.catalog, combat.nativeDefinition.modules),
      delays,
      offset
    )
  };
}

export function run(
  binding: SimulationModule,
  id: ProfessionId,
  saved: Record<string, unknown>,
  output: 'score' | 'report'
): SimulationScore | SimulationReport {
  const { inputs, warnings } = prepare(binding, saved);
  const request = { profession: binding.combat, ...inputs };
  const result =
    output === 'score'
      ? simulateGw2({ ...request, output: 'score' })
      : simulateGw2({ ...request, output: 'detailed', collectChartData: false });
  const totals = {
    version: __SIMULATOR_VERSION__,
    profession: id,
    seed: normalizeSimulationRandomness(inputs.config.randomness).seed,
    dps: result.dps,
    totalDamage: result.totalDamage,
    strikeDamage: result.strikeDamage,
    conditionDamage: result.conditionDamage,
    dpsStartSeconds: result.dpsStartTime,
    dpsWindowSeconds: result.dpsWindow,
    warnings: [
      ...warnings,
      ...result.warnings.map(({ at, ...warning }) => ({ ...warning, ...(at === undefined ? {} : { atSeconds: at }) }))
    ]
  };

  if (!('steps' in result)) return { ...totals, output: 'score' };

  return {
    ...totals,
    output: 'report',
    rotationApm: result.rotationApm.apm,
    steps: result.steps.map((step) => ({
      rotationCommandIndex: step.rotationCommandIndex,
      skillName: step.skillName,
      skillId: step.skillId ?? null,
      startMs: step.start,
      endMs: step.end,
      interrupted: step.interrupted ?? false,
      invalidReason: step.invalidReason ?? null
    })),
    breakdown: result.breakdown.map(({ name, skillId, sourceSkill, damage, strikeDamage, conditionDamage, hits }) => ({
      name,
      skillId: skillId ?? null,
      sourceSkill,
      damage,
      strikeDamage,
      conditionDamage,
      hits
    }))
  };
}
