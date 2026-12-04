import { gw2Time } from '#gw2/platform/combat/clock.js';
import type { SimulationEventBase } from '#gw2/platform/events/events.js';
import { denySkillCast, retryCast, type AvailabilityResult } from '#gw2/platform/execution/availability.js';
import type { RuntimeCast } from '#gw2/platform/execution/cast-contracts.js';
import type { MechanicQueriesOf } from '#gw2/platform/profession-definition/mechanic-context.js';
import type { RuntimeHooks } from '#gw2/platform/profession-definition/runtime-hooks.js';
import { professionCoreState } from '#gw2/platform/profession-definition/state.js';
import { isTraitEffect } from '#gw2/platform/profession-definition/trait-emission.js';
import type { ElementalistTransitionDelivery } from '#gw2/professions/elementalist/core/mechanics/attunement-transition.js';
import { advanceElementalistEtchings } from '#gw2/professions/elementalist/core/mechanics/spear.js';
import { attunementInvoked, attunementReleased } from '#gw2/professions/elementalist/core/mechanics/trigger-points.js';
import { isElementalistAttunement } from '#gw2/professions/elementalist/core/state.js';
import {
  ELEMENTALIST_ATTUNEMENT_SKILL_IDS,
  ELEMENTALIST_OVERLOAD_SKILL_IDS
} from '#gw2/professions/elementalist/data/ids.js';
import { tempestOverloadDwell } from '#gw2/professions/elementalist/specializations/tempest/mechanics/overload-dwell.js';
import { tempestTransitionObserved } from '#gw2/professions/elementalist/specializations/tempest/mechanics/trigger-points.js';
import type {
  ElementalistRuntime,
  ElementalistRuntimeState,
  ElementalistSkill
} from '#gw2/professions/elementalist/types.js';

// Every attunement's overload is attributed to the profession mechanic rather than the held weapon.
const OVERLOAD_SKILL_IDS = new Set<number>(Object.values(ELEMENTALIST_OVERLOAD_SKILL_IDS));

// Gate overloads on the current attunement and on the singularity: the attunement must already be
// the primary one and must have been held for the dwell time. Non-overload skills pass through.
function tempestOverloadAvailability(
  context: MechanicQueriesOf<ElementalistRuntime>,
  skill: ElementalistSkill
): AvailabilityResult {
  if (!skill.overload) return { ready: true };

  const state = professionCoreState(context.profession);

  if (skill.attunement !== state.primaryAttunement) {
    return denySkillCast(skill, 'elementalist.tempest-attunement', `requires ${String(skill.attunement)} attunement.`);
  }

  // Transcendent Tempest shortens the dwell, and alacrity speeds the singularity's formation.
  const dwell = tempestOverloadDwell(context.helpers, context);
  // The configured starting attunement carries a negative entry stamp and needs no dwell.
  const startingAttunementReady = state.attunementEnteredAt < 0;
  // Dwell readiness shares the queued canonical instant without allowing an early overload.
  const readyAt = startingAttunementReady ? context.time : gw2Time(state.attunementEnteredAt + dwell);
  return readyAt > context.time
    ? retryCast(
        readyAt,
        'elementalist.tempest-dwell',
        `${skill.name} is unavailable until the attunement singularity forms.`
      )
    : { ready: true };
}

// Fire the traits that pay out as an overload begins: the conduit boons, and the core
// attunement-entry proc matching the channeled element.
export function startTempestOverload(
  context: ElementalistRuntime,
  cast: RuntimeCast<ElementalistSkill>,
  skill: ElementalistSkill
): void {
  if (!skill.overload) return;

  // Beginning an overload replays the core attunement-entry traits, so fire the proc that belongs
  // to the channeled element (Water has no such proc).
  if (isElementalistAttunement(skill.attunement))
    context.fireTrigger(attunementInvoked, {
      at: cast.start,
      skill,
      target: skill.attunement,
      claimTrait: () => true,
      emissionCast: { activationId: cast.id, skillId: cast.skill.id, offTarget: cast.command.offTarget }
    });
}

/** Fire overloads release their attunement between the shared completing and completed trait boundaries. */
export function completeTempestOverload(
  context: ElementalistRuntime,
  cast: RuntimeCast<ElementalistSkill>,
  skill: ElementalistSkill
): void {
  if (!skill.overload) return;

  const attunement = String(skill.attunement);

  if (attunement === 'Fire') {
    context.fireTrigger(attunementReleased, {
      at: cast.effectiveEnd,
      sourceId: skill.id,
      emissionCast: {
        activationId: cast.id,
        skillId: cast.skill.id,
        offTarget: cast.command.offTarget
      }
    });
  }
}

// Overload packets use the profession profile; triggered traits retain their own weapon strength.
function prepareTempestOverloadEvent(_context: ElementalistRuntime, event: SimulationEventBase): SimulationEventBase {
  return !isTraitEffect(event) && OVERLOAD_SKILL_IDS.has(Number(event.skillId ?? event.sourceId))
    ? { ...event, skillWeapon: 'Profession mechanic' }
    : event;
}

/** Fresh Air resets the overload before ordinary Water-entry rewards are considered. */
export function observeTempestAttunement(
  context: ElementalistRuntime,
  { transition, cause }: ElementalistTransitionDelivery
): void {
  if (transition.kind === 'fresh-air') {
    context.cooldownController.clear(ELEMENTALIST_OVERLOAD_SKILL_IDS.Air);
    return;
  }

  if (transition.kind === 'swap') context.fireTrigger(tempestTransitionObserved, { transition, cause });
}

/** Overload completion owns attunement lockouts and the additional etching credits. */
const tempestOverloadActions = {
  'elementalist.tempest.overload-lockout'(context, trigger) {
    if (trigger.kind !== 'cast') throw new TypeError('Overload lockout requires a cast trigger.');

    const { cast, skill } = trigger;
    const attunement = String(skill.attunement);

    // Copy the overload's base progress to align both recharges while retaining longer lockouts.
    if (isElementalistAttunement(attunement)) {
      const readyAt = context.cooldownController.readyAt(skill.id) ?? cast.effectiveEnd;

      if (readyAt > (context.cooldownController.readyAt(ELEMENTALIST_ATTUNEMENT_SKILL_IDS[attunement]) ?? 0)) {
        context.cooldownController.copy(skill.id, ELEMENTALIST_ATTUNEMENT_SKILL_IDS[attunement]);
      }
    }
  },
  'elementalist.tempest.etching-credits'(context, trigger) {
    if (trigger.kind !== 'cast') throw new TypeError('Etching credit requires a cast trigger.');

    // Let Core grant its one ordinary credit first, then settle before another same-time cast commits.
    context.scheduleForCast('elementalist.tempest.etching-credits', context.time, trigger.cast, {}, undefined, -101);
  }
} satisfies NonNullable<RuntimeHooks<ElementalistRuntimeState, ElementalistSkill>['sideEffectHandlers']>;

/** Extra overload credits follow Core credit settlement before another cast can observe the etching. */
const tempestOverloadTasks = {
  'elementalist.tempest.etching-credits'(context, data) {
    const { cast } = data as { cast: RuntimeCast<ElementalistSkill> };
    // Preserve the simulated overload behavior: two extra credits after Core's ordinary credit, without capping progress.
    advanceElementalistEtchings(context, cast.skill, 2);
  }
} satisfies NonNullable<RuntimeHooks<ElementalistRuntimeState, ElementalistSkill>['tasks']>;

/** Overload actions, channel work, eligibility, and event preparation share one owner. */
export const tempestOverloadLifecycle = {
  sideEffectHandlers: tempestOverloadActions,
  tasks: tempestOverloadTasks,
  availability: tempestOverloadAvailability,
  prepareEvent: prepareTempestOverloadEvent
} satisfies RuntimeHooks<ElementalistRuntimeState, ElementalistSkill>;
