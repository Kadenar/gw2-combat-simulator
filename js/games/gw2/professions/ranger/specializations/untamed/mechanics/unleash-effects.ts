import { gw2Time } from '#gw2/platform/combat/clock.js';
import { isInternalCooldownReady } from '#gw2/platform/combat/procs/registry.js';
import { ACTOR, BOON } from '#gw2/platform/constants.js';
import type { Gw2ResolverEvent } from '#gw2/platform/events/resolver-event.js';
import type { AvailabilityResult } from '#gw2/platform/execution/availability.js';
import { denySkillCast as deny } from '#gw2/platform/execution/availability.js';
import type { RuntimeCast } from '#gw2/platform/execution/cast-contracts.js';
import type { MechanicQueriesOf } from '#gw2/platform/profession-definition/mechanic-context.js';
import type { RuntimeHooks } from '#gw2/platform/profession-definition/runtime-hooks.js';
import { defineTriggerPoint } from '#gw2/platform/profession-definition/trigger-points.js';
import { balanceNumber, skillNumber } from '#gw2/platform/skills/balance-profiles.js';
import { emitRangerAction } from '#gw2/professions/ranger/core/events.js';
import { isPetStrike, isPlayerStrike } from '#gw2/professions/ranger/core/mechanics/resolution-helpers.js';
import { RANGER_SKILL_IDS as ID, RANGER_TRAIT_IDS as TRAIT } from '#gw2/professions/ranger/data/ids.js';
import { untamedState } from '#gw2/professions/ranger/specializations/untamed/state.js';
import type { RangerRuntime, RangerRuntimeState, RangerSkill } from '#gw2/professions/ranger/types.js';

/** Match the player and pet skill bars to the current unleash owner, with a separate deadline for player ambushes. */
export function untamedCastAvailability(
  context: MechanicQueriesOf<RangerRuntime>,
  skill: RangerSkill
): AvailabilityResult {
  const state = untamedState.from(context.profession);

  if (skill.id === ID.UNLEASH_RANGER && state.rangerUnleashed) {
    return deny(skill, 'ranger.ranger-unleashed', 'the ranger is already unleashed.');
  }

  if (skill.id === ID.UNLEASH_PET && !state.rangerUnleashed) {
    return deny(skill, 'ranger.pet-unleashed', 'the pet is already unleashed.');
  }

  if (skill.unleashedPetSkill && state.rangerUnleashed) {
    return deny(skill, 'ranger.pet-not-unleashed', 'Unleash Pet first.');
  }

  // Natural pet commands are replaced by the unleashed pet bar while the pet holds unleash.
  if (skill.petSkill && !state.rangerUnleashed) {
    return deny(skill, 'ranger.not-unleashed', 'Unleash Ranger first.');
  }

  if (skill.unleashedAmbushSkill) {
    if (!state.rangerUnleashed) {
      return deny(skill, 'ranger.not-unleashed', 'Unleash Ranger first.');
    }

    // ambushReadyUntil is a deadline, not a cooldown: the window closes when time reaches it.
    if (context.time >= state.ambushReadyUntil) {
      return deny(skill, 'ranger.ambush-unavailable', 'unleash to make an ambush available.');
    }
  }

  return { ready: true };
}

const UNLEASHED_POWER = 'ranger.untamed.unleashedPower';

/** Let Loose replaces the current window and clears recharge even when the pet holds unleash. */
export function resetAmbush(runtime: RangerRuntime): void {
  const state = untamedState.from(runtime.profession);
  runtime.procs.setDeadline(UNLEASHED_POWER, 0);
  state.ambushReadyUntil = 0;
  state.ambushCastId = null;

  if (state.rangerUnleashed) grantAmbush(runtime);
}

/** Each return to the ranger opens a fresh window unless an ambush is in progress or recharging. */
function grantAmbush(runtime: RangerRuntime): void {
  const state = untamedState.from(runtime.profession);

  if (state.ambushCastId || !isInternalCooldownReady(runtime.time, runtime.procs.deadline(UNLEASHED_POWER))) return;

  state.ambushReadyUntil = gw2Time(runtime.time + balanceNumber(runtime.helpers, TRAIT.UNLEASHED_POWER, 'duration'));
}

/** Commit the first strike's recharge time unless Let Loose has already replaced this ambush. */
function finishAmbush(runtime: RangerRuntime, cast: RuntimeCast<RangerSkill>): void {
  if (!cast.skill.unleashedAmbushSkill) return;

  const state = untamedState.from(runtime.profession);

  if (state.ambushCastId !== cast.id) return;

  state.ambushCastId = null;

  if (!cast.cancelledBeforeCommit) runtime.procs.claim(TRAIT.UNLEASHED_POWER, UNLEASHED_POWER, cast.rechargeStart);
}

/** Accepted player and pet strikes advance cross-buffs before player-only ambush rewards. */
export const untamedStrike = defineTriggerPoint<{ readonly event: Gw2ResolverEvent }>('ranger.untamed-strike', [
  TRAIT.FEROCIOUS_SYMBIOSIS,
  TRAIT.LET_LOOSE
]);

/** Accepted transfers notify Biorhythm after the new unleash state is established, naming the transfer skill. */
export const untamedUnleashed = defineTriggerPoint<{ readonly skill: RangerSkill }>('ranger.untamed-unleashed', [
  TRAIT.BIORHYTHM
]);

/** Giving unleash to the pet closes an unused ambush window without spending its cooldown. */
function unleash(runtime: RangerRuntime, cast: RuntimeCast<RangerSkill>, rangerUnleashed: boolean): void {
  const state = untamedState.from(runtime.profession);
  state.rangerUnleashed = rangerUnleashed;
  const readyAt = gw2Time(cast.start + skillNumber(cast.skill, 'cooldown'));
  // Both directions share one ready time; changing the visible toggle must not allow an immediate transfer back.
  runtime.cooldownController.setReadyAt(ID.UNLEASH_RANGER, readyAt);
  runtime.cooldownController.setReadyAt(ID.UNLEASH_PET, readyAt);

  if (rangerUnleashed) grantAmbush(runtime);
  else state.ambushReadyUntil = 0;

  runtime.fireTrigger(untamedUnleashed, { skill: cast.skill });
}

/** Both unleash transitions and ambush consumption share the availability and grant owner. */
const unleashActions: NonNullable<RuntimeHooks<RangerRuntimeState, RangerSkill>['sideEffectHandlers']> = {
  // Poison is checked by the impact reaction; deliver only its selected-catalog component.
  'ranger.toxic-shot'(runtime, context) {
    if (context.kind !== 'effect') return;

    emitRangerAction(runtime, context.trigger.event.at, context.skill, 'poisoned-target', {
      attribution: {
        source: 'ranger',
        sourceId: ID.TOXIC_SHOT,
        actorType: ACTOR.PLAYER,
        skillId: ID.TOXIC_SHOT,
        skillName: context.skill.name,
        activationId: context.trigger.event.activationId
      }
    });
  },
  'ranger.ambush-consume'(runtime, context) {
    if (context.kind !== 'cast') return;

    const state = untamedState.from(runtime.profession);
    state.ambushReadyUntil = 0;
    state.ambushCastId = context.cast.id;
  },
  'ranger.unleash-ranger'(runtime, context) {
    if (context.kind === 'cast') unleash(runtime, context.cast, true);
  },
  'ranger.unleash-pet'(runtime, context) {
    if (context.kind === 'cast') unleash(runtime, context.cast, false);
  }
};

/** Accepted player and pet strikes notify the ordered trait listeners once through the unleash owner. */
function reactToUntamedStrike(context: RangerRuntime, event: Gw2ResolverEvent): void {
  if (
    // Only hitting strikes (coefficient > 0) advance trait state; misses and barrier hits are excluded.
    !(Number(event.coefficient) > 0) ||
    (!isPlayerStrike(event) && !isPetStrike(event))
  ) {
    return;
  }

  context.fireTrigger(untamedStrike, { event });
}

/** Unleash transitions, ambush availability, and the ordered strike trigger share one owner. */
export const untamedUnleashLifecycle = {
  availability: untamedCastAvailability,
  prepareEvent(runtime, event) {
    // A transfer during the windup changes the planting boon. Later transfers cannot change it.
    if (event.type !== 'buff' || event.sourceId !== ID.EXPLODING_SPORES) return event;

    if (event.kind !== BOON.MIGHT && event.kind !== BOON.PROTECTION) return event;

    const boon = untamedState.from(runtime.profession).rangerUnleashed ? BOON.MIGHT : BOON.PROTECTION;
    return event.kind === boon ? event : null;
  },
  onCastCommit: finishAmbush,
  onCastCancel: finishAmbush,
  sideEffectHandlers: unleashActions,
  reactions: { 'damage.resolved': reactToUntamedStrike }
} satisfies RuntimeHooks<RangerRuntimeState, RangerSkill>;
