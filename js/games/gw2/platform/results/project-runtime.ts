/** Selects output projection after combat settles; detailed runs must provide their damage report owner. */
import { gw2Time } from '#gw2/platform/combat/clock.js';
import { ACTOR } from '#gw2/platform/constants.js';
import { sharedBundleAvailability } from '#gw2/platform/equipment/rotation-grants.js';
import type { Gw2ResolverEvent } from '#gw2/platform/events/resolver-event.js';
import type { RuntimeProfession } from '#gw2/platform/profession-definition/runtime-contract.js';
import { projectBatchObservations } from '#gw2/platform/results/batch-observations.js';
import { sustainedAllyCoverage } from '#gw2/platform/results/boon-generation.js';
import { buildCombatResult, buildSimulationScore } from '#gw2/platform/results/combat-result.js';
import type { DamageReportProjection } from '#gw2/platform/results/damage-report.js';
import { locateDiagnostics } from '#gw2/platform/results/diagnostics.js';
import { projectInputTrace } from '#gw2/platform/results/input-trace.js';
import { observeRuntimeEffects } from '#gw2/platform/results/observe-effects.js';
import { planningState } from '#gw2/platform/results/planning-state.js';
import { projectResolvedEvents } from '#gw2/platform/results/resolved-events.js';
import { rotationApm } from '#gw2/platform/results/rotation-apm.js';
import type {
  Gw2SimulationObservations,
  Gw2SimulationResult,
  Gw2SimulationScore
} from '#gw2/platform/results/types.js';
import type { DamageRuntimeResult, RuntimeExecution } from '#gw2/platform/simulation/run-contract.js';
import type { Gw2Runtime } from '#gw2/platform/simulation/runtime-state.js';
import type { SkillId } from '#gw2/platform/skills/types.js';
import { cloneData } from '#kernel/core/clone.js';

/** Read cooldowns, effects and availability at the same settled instant. */
export function projectRuntimePlanningState<T extends object>(
  runtime: Gw2Runtime<T>,
  profession: RuntimeProfession<T>,
  pendingRecharges?: ReadonlyMap<SkillId, number>
) {
  return planningState(
    { ...runtime, combatActive: runtime.engagement.active, catalog: profession.catalog, pendingRecharges },
    profession.projectPlanningState,
    (skill) => {
      const shared = sharedBundleAvailability(runtime, skill);

      if (shared) return shared;

      const resolved = profession.resolveCastSkill?.(runtime.mechanicQueries, skill) ?? skill;
      return (
        profession.availability?.(runtime.mechanicQueries, resolved, { type: 'cast', skillId: resolved.id }) ?? {
          ready: true
        }
      );
    },
    observeRuntimeEffects(runtime, profession)
  );
}

/** Project settled combat and planning facts without dispatching work or advancing time. */
export function projectRuntimeResult<T extends object>(
  runtime: Gw2Runtime<T>,
  profession: RuntimeProfession<T>,
  execution: RuntimeExecution<T>,
  {
    output,
    collectSustainedBoonCoverage,
    executed,
    playerState,
    damageCompletionTime,
    projectDamageReport
  }: {
    output: Gw2Runtime<T>['output'];
    collectSustainedBoonCoverage: boolean;
    executed: Gw2ResolverEvent[];
    playerState?: Gw2SimulationResult['planningState'];
    damageCompletionTime?: () => number;
    projectDamageReport?: (dpsWindow: number) => DamageReportProjection;
  }
): DamageRuntimeResult | Gw2SimulationResult | Gw2SimulationScore | Gw2SimulationObservations {
  if (runtime.rotationEndTime == null) throw new Error('Results require settled command execution.');

  // Resolution retained only the measurement's owned packets.
  if (output === 'damage') {
    return {
      events: projectResolvedEvents(runtime.resolved, runtime.deathTime ?? runtime.horizon!),
      castSeconds: runtime.steps.length ? (runtime.steps[0].end - runtime.steps[0].start) / 1000 : 0,
      // Pending damage stays incomplete until its actual canonical deadline.
      complete: damageCompletionTime!() <= runtime.time
    };
  }

  const base = buildSimulationScore(runtime, runtime.rotationEndTime);
  // A detailed finalist and its chart share one projection over the same combat window.
  const generation = runtime.boonReport?.project(
    runtime.resolved,
    base.combatStartTime ?? base.dpsStartTime,
    base.combatEndTime
  );
  const score =
    collectSustainedBoonCoverage && generation
      ? { ...base, sustainedAllyCoverage: sustainedAllyCoverage(generation.sustained) }
      : base;

  if (output === 'score') {
    return score;
  }

  // Include passive proc rows so observations and detailed output retain the same proc timeline.
  if (output === 'observations') {
    execution.report?.(runtime, score.combatEndTime);
    return projectBatchObservations(runtime, score, executed);
  }

  if (!projectDamageReport) throw new Error('Detailed results require a damage report projector.');

  execution.report?.(runtime, score.combatEndTime);
  // Index companion casts and weapon swaps in one scan over executed events.
  const companionActions = new Map<unknown, Gw2ResolverEvent>();
  const weaponSwaps = new Map<unknown, number | undefined>();
  for (let index = 0; index < executed.length; index += 1) {
    const event = executed[index]!;

    if (
      event.type === 'action' &&
      event.actorType === ACTOR.SUMMON &&
      event.activationId &&
      event.skillId != null &&
      profession.catalog.skillsById.get(event.skillId)?.independentCast
    )
      companionActions.set(event.activationId, event);
    else if (
      event.type === 'weapon_set' &&
      event.skillId != null &&
      profession.catalog.skillsById.get(event.skillId)?.inputCategory === 'weapon-swap'
    )
      weaponSwaps.set(event.activationId, event.weaponSet);
  }

  const steps = runtime.steps.map((step) => {
    const weaponSwapTo = weaponSwaps.get(step.activationId);

    if (weaponSwapTo != null) step = { ...step, weaponSwapTo };

    const action = companionActions.get(step.activationId);

    if (step.invalid || !action || typeof action.endsAt !== 'number' || typeof action.fullEndsAt !== 'number')
      return step;

    return {
      ...step,
      start: Math.round(action.at * 1000),
      end: Math.round(action.endsAt * 1000),
      fullCastMs: Math.round((action.fullEndsAt - action.at) * 1000),
      interrupted: gw2Time(action.endsAt) < gw2Time(action.fullEndsAt)
    };
  });
  // Project accepted commands once so APM and binding activity share the same action population.
  const inputTrace = projectInputTrace(
    runtime.inputActions,
    runtime.engagement.startTime ?? 0,
    runtime.rotationEndTime
  );
  const combat = buildCombatResult(
    runtime,
    score,
    executed,
    projectDamageReport(score.dpsWindow),
    runtime.effectRecorder ? generation : undefined
  );
  const result = {
    ...combat,
    ...(runtime.encounter ? { encounter: runtime.encounter.result(score.combatEndTime) } : {}),
    // Delayed notices name their activation; reported steps map it to the authored input once, for every consumer.
    warnings: locateDiagnostics(combat.warnings, steps),
    output: 'detailed' as const,
    // Output consumers may edit their observations without changing accepted command history.
    steps: cloneData(steps),
    inputTrace,
    rotationApm: rotationApm(
      { steps, events: executed, inputTrace },
      execution.driver.cursor.commands,
      profession.catalog
    ),
    planningState: playerState ?? projectRuntimePlanningState(runtime, profession)
  };
  return result;
}
