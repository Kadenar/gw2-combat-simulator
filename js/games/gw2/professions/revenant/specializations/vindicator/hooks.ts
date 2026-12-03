import { hasTrait } from '#gw2/platform/builds/selected-traits.js';
import { ENDURANCE } from '#gw2/platform/combat/resources/endurance-rules.js';
import { ACTOR } from '#gw2/platform/constants.js';
import { strikeEffectCoefficient } from '#gw2/platform/effects/authoring.js';
import { CAST_READY, denySkillCast } from '#gw2/platform/execution/availability.js';
import type { RuntimeHooks } from '#gw2/platform/profession-definition/runtime-hooks.js';
import { balanceNumber } from '#gw2/platform/skills/balance-profiles.js';
import { SHARED_SKILL_IDS } from '#gw2/platform/skills/shared-actions.js';
import type { SkillId } from '#gw2/platform/skills/types.js';
import type { RevenantRuntime } from '#gw2/professions/revenant/core/events.js';
import { eliteLegendInvoked } from '#gw2/professions/revenant/core/mechanics/trigger-points.js';
import { allianceSlots } from '#gw2/professions/revenant/data/alliance.js';
import { REVENANT_SKILL_IDS as ID, REVENANT_TRAIT_IDS as TRAIT } from '#gw2/professions/revenant/data/ids.js';
import {
  VINDICATOR_AIRBORNE_MS,
  VINDICATOR_DODGE_INPUT,
  VINDICATOR_DODGE_MS
} from '#gw2/professions/revenant/data/vindicator-dodge.js';
import { vindicatorBuffPolicies } from '#gw2/professions/revenant/specializations/vindicator/effect-state.js';
import {
  energyMeldCompleted,
  energyMeldEnduranceGranted,
  vindicatorLanded
} from '#gw2/professions/revenant/specializations/vindicator/mechanics/trigger-points.js';
import {
  scheduleLanding,
  selectedDodge,
  VINDICATOR_LANDING_TASK
} from '#gw2/professions/revenant/specializations/vindicator/skills/dodge-skills.js';
import { vindicatorState } from '#gw2/professions/revenant/specializations/vindicator/state.js';
import { forerunnerOfDeathActive } from '#gw2/professions/revenant/specializations/vindicator/traits/behavior.js';
import type { RevenantConfig, RevenantRuntimeState, RevenantSkill } from '#gw2/professions/revenant/types.js';
import { boundedNumber } from '#kernel/core/numeric.js';

const ENERGY_MELD_IDS = new Set<SkillId>([ID.ENERGY_MELD, ID.ENERGY_MELD_ID_72058]);

/** Landing consumes an armed Reaver's Curse, strikes with the Forerunner window it lands in, then renews it. */
function land(runtime: RevenantRuntime, data: unknown): void {
  const { skillId, activationId, origin } = data as { skillId: SkillId; activationId: string; origin: number };
  const profile = selectedDodge(runtime);
  const effect = profile?.effects?.find((candidate) => candidate.type === 'strike' || candidate.type === 'boon');

  if (!profile || !effect) return;

  // An armed charge includes landing exactly at expiry; zero is the unarmed sentinel.
  const reaversCurse = consumeReaversCurse(runtime);

  if (effect.type === 'strike' && strikeEffectCoefficient(effect) > 0) {
    const forerunnerActive = forerunnerOfDeathActive(runtime);
    // Consume once, then retain the selected factor on every landing strike.
    const reaversCurseDamageFactor = reaversCurse
      ? Math.max(0, balanceNumber(runtime.helpers, TRAIT.REAVERS_CURSE, 'damageMultiplier'))
      : undefined;
    runtime.effects.emit({
      kind: 'profile',
      profile: profile,
      effects: profile.effects?.filter((effect) => effect.type === 'strike'),
      at: origin,
      attribution: {
        source: 'revenant',
        sourceId: skillId,
        actorType: ACTOR.PLAYER,
        skillId,
        skillName: profile.name,
        activationId
      },
      transform: (event) => ({
        ...event,
        name: profile.name,
        // Damage rows show the selected landing while cast accounting retains the shared Dodge input.
        icon: profile.icon,
        skillWeapon: 'Unequipped',
        metadata: {
          ...event.metadata,
          ...(reaversCurseDamageFactor == null ? {} : { reaversCurseDamageFactor }),
          forerunnerOfDeathActive: forerunnerActive
        }
      })
    });
    runtime.fireTrigger(vindicatorLanded, { profile, activationId });
  }

  // Secondary effects retain their own timing and applications, independent of the strike timeline.
  runtime.effects.emit({
    kind: 'profile',
    profile: profile,
    effects: profile.effects?.filter((effect) => effect.type === 'boon' || effect.type === 'condition'),
    at: origin,
    fullEnd: runtime.time,
    attribution: {
      source: 'revenant',
      sourceId: profile.id,
      actorType: ACTOR.PLAYER,
      skillId: profile.id,
      skillName: profile.name,
      activationId
    }
  });
}

/** Energy Meld arms Reaver's Curse and refunds in-combat Energy independently of its boon reward. */
function energyMeld(runtime: RevenantRuntime): void {
  runtime.fireTrigger(energyMeldCompleted);
}

/** Vindicator owns its dodge landings, Energy Meld, and Alliance invocation on the shared live state. */
export const vindicatorHooks: RuntimeHooks<RevenantRuntimeState, RevenantSkill> = {
  // Apply the saved starting pool before opening actions evaluate dodge availability.
  initialize(runtime) {
    const initial = (runtime.config as RevenantConfig).initialEndurance;
    runtime.endurance.spend(ENDURANCE.maximum - boundedNumber(initial, ENDURANCE.maximum, 0, ENDURANCE.maximum));
  },
  buffPolicies: vindicatorBuffPolicies,
  // The F4 attack needs its grandmaster, but never requires Alliance to be equipped or active.
  availability(runtime, skill) {
    if (skill.id === ID.ARCHEMORUS_STRIKE && !hasTrait(runtime, TRAIT.FRIEND_OF_THE_LUXONS))
      return denySkillCast(skill, 'revenant.friend-of-the-luxons-required', 'select Friend of the Luxons.');

    // Faction gates apply to slots 6 through 10 and their flips. F4 is a trait skill available to either faction.
    const faction = allianceSlots(runtime.helpers.skillsById).factionBySkill.get(skill.id);

    if (faction && faction !== vindicatorState.from(runtime.profession).allianceFaction)
      return denySkillCast(
        skill,
        'revenant.inactive-alliance-faction',
        `use Alliance Tactics to select ${faction} skills.`
      );

    return CAST_READY;
  },
  // Saved Jump commands keep their identity while display and execution use the shared endurance-paying input.
  modifySkillId: (_context, skillId) => (skillId === VINDICATOR_DODGE_INPUT.id ? SHARED_SKILL_IDS.DODGE : skillId),
  // Resolve before admission so the shared input occupies the full jump's non-instant execution lane.
  resolveCastSkill: (_runtime, skill) =>
    skill.id === SHARED_SKILL_IDS.DODGE ? { ...skill, castTimeMs: VINDICATOR_DODGE_MS } : skill,
  sideEffectHandlers: {
    'revenant.alliance-tactics'(runtime) {
      const state = vindicatorState.from(runtime.profession);
      state.allianceFaction = state.allianceFaction === 'Luxon' ? 'Kurzick' : 'Luxon';
    },
    'revenant.energy-meld-endurance'(runtime, context) {
      if (context.kind === 'cast') runtime.fireTrigger(energyMeldEnduranceGranted);
    }
  },
  onCastStart(runtime, cast) {
    // Endurance has already been paid; cancelled jumps keep that cost but produce no landing.
    if (cast.skill.id === SHARED_SKILL_IDS.DODGE && !cast.cancelledBeforeCommit)
      scheduleLanding(runtime, cast, cast.start + VINDICATOR_AIRBORNE_MS / 1000);
  },
  onCastCommit(runtime, cast) {
    if (ENERGY_MELD_IDS.has(cast.skill.id)) energyMeld(runtime);

    if (cast.skill.id === ID.SWAP_LEGENDS) runtime.fireTrigger(eliteLegendInvoked);
  },
  tasks: { [VINDICATOR_LANDING_TASK]: land }
};

/** Consumes a still-valid armed landing charge, including its exact expiry boundary. */
function consumeReaversCurse(runtime: RevenantRuntime): boolean {
  const state = vindicatorState.from(runtime.profession);
  const reaversCurse =
    hasTrait(runtime, TRAIT.REAVERS_CURSE) && state.reaversCurseUntil > 0 && state.reaversCurseUntil >= runtime.time;

  if (reaversCurse) state.reaversCurseUntil = 0;

  return reaversCurse;
}
