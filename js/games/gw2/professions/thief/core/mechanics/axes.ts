/** Own axe actions, landing, recall, and combat-entry expiry behind one lifecycle contribution. */
import { gw2Time } from '#gw2/platform/combat/clock.js';
import { ACTOR, CONDITION, WEAPON } from '#gw2/platform/constants.js';
import type { ActionContext } from '#gw2/platform/effects/actions.js';
import type { AutoattackChainOverride } from '#gw2/platform/execution/autoattack-chains.js';
import type { RuntimeCast } from '#gw2/platform/execution/cast-contracts.js';
import type { RuntimeHooks } from '#gw2/platform/profession-definition/runtime-hooks.js';
import { requireSkill } from '#gw2/platform/skills/balance-profiles.js';
import type { SkillId } from '#gw2/platform/skills/types.js';
import { buildThiefCondition } from '#gw2/professions/thief/core/events.js';
import type { ThiefRuntime } from '#gw2/professions/thief/core/events.js';
import { MAXIMUM_SPINNING_AXES } from '#gw2/professions/thief/core/state.js';
import { THIEF_SKILL_IDS as ID } from '#gw2/professions/thief/data/ids.js';
import type { ThiefRuntimeState, ThiefSkill } from '#gw2/professions/thief/types.js';

const THIEF_AXE_LAND = 'thief.axe-land';
// Assault can catch an outbound Salvo before it lands and displaces a grounded Volley axe.
const ASSAULT_SELECTION_MS = 440;
const ASSAULT_HIT_FROM_START = { salvo: 0.48, volley: 0.96, spinning: 0.96 };
const RECALL_HIT_FROM_RELEASE = { salvo: 0.04, volley: 0.48, spinning: 0.52 };

// Only the Volley selected at the cancelled follow-up's end keeps that throw available.
export const thiefVolleyChainOverride = {
  id: 'thief.volley-preserves-spinning-axe',
  chainRootIds: [ID.SPINNING_AXE_ID_71967],
  interruptingSkillIds: [ID.VENOMOUS_VOLLEY],
  when: ({ interruptingSkill }: { interruptingSkill: ThiefSkill }) =>
    interruptingSkill.thiefPreservesAxeFollowup === true,
  decision: 'preserve'
} satisfies AutoattackChainOverride;

/** Committed throws create axes even off target or before combat; damage eligibility does not own the projectile pool. */
function grantThiefGroundAxe(runtime: ThiefRuntime, context: ActionContext<ThiefSkill>): void {
  if (context.kind !== 'cast') return;

  const { cast } = context;
  const strike = cast.skill.effects?.find((effect) => effect.type === 'strike');

  if (!strike) return;

  const impact = (strike.timingAnchor === 'castStart' ? cast.start : cast.fullEnd) + (strike.atMs ?? 0) / 1000;
  // Salvo remains airborne for 720 ms after impact. The velocity increase applies to ordinary throws.
  const release = cast.start + (cast.skill.interruptCommitMs ?? 0) / 1000;
  const landing = context.skill.stealthAttack
    ? impact + 0.72
    : release + Math.max(0, impact + 0.56 - release) * (1500 / 1800);
  const landsAt = gw2Time(Math.max(runtime.time, landing));
  for (let index = 0; index < (strike.hits ?? 1); index++) {
    const axe = {
      id: `${cast.id}:${index}`,
      skillId: context.skill.id
    };
    runtime.profession.core.outboundAxes.push(axe);
    runtime.schedule(THIEF_AXE_LAND, landsAt, { id: axe.id });
  }
}

/** Release the recalled generation before aftercast so it cannot absorb axes thrown by the following skill. */
function scheduleThiefAxeRecall(runtime: ThiefRuntime, context: ActionContext<ThiefSkill>): void {
  if (context.kind !== 'cast' || context.cast.cancelledBeforeCommit) return;

  const cast = context.cast;
  const selectionMs = cast.skill.id === ID.ORCHESTRATED_ASSAULT ? ASSAULT_SELECTION_MS : cast.skill.interruptCommitMs;
  const at = selectionMs == null ? cast.fullEnd : cast.start + selectionMs / 1000;
  runtime.scheduleForCast('thief.recall-axes', gw2Time(at), cast);
}

/** Lower-priority ground axes are replaced first; age breaks ties within a projectile type. */
function axePriority(skillId: SkillId): number {
  if (skillId === ID.CUNNING_SALVO || skillId === ID.MALICIOUS_CUNNING_SALVO) return 2;

  return skillId === ID.VENOMOUS_VOLLEY ? 1 : 0;
}

/** Only landing claims one of six slots; a recalled flight makes its queued landing a no-op. */
function landThiefAxe(runtime: ThiefRuntime, data: unknown): void {
  const core = runtime.profession.core;
  const index = core.outboundAxes.findIndex((axe) => axe.id === (data as { id: string }).id);

  if (index < 0) return;

  const [landed] = core.outboundAxes.splice(index, 1);
  core.spinningAxes = core.spinningAxes.filter((axe) => axe.expiresAt > runtime.time);

  if (core.spinningAxes.length >= MAXIMUM_SPINNING_AXES) {
    const lowestPriority = Math.min(...core.spinningAxes.map((axe) => axePriority(axe.skillId)));

    // Fizzling leaves protected axes and their expiry times intact.
    if (lowestPriority > axePriority(landed.skillId)) return;

    const replace = core.spinningAxes.findIndex((axe) => axePriority(axe.skillId) === lowestPriority);
    core.spinningAxes.splice(replace, 1);
  }

  core.spinningAxes.push({
    skillId: landed.skillId,
    expiresAt: runtime.engagement.combatMechanicsAllowed() ? gw2Time(runtime.time + 10) : Infinity
  });
}

/** Precombat axes remain available throughout the opener and begin aging only when combat starts. */
function startThiefAxeExpiry(runtime: ThiefRuntime): void {
  for (const axe of runtime.profession.core.spinningAxes) {
    if (axe.expiresAt === Infinity) axe.expiresAt = gw2Time(runtime.time + 10);
  }
}

/** Recall repeats each live projectile's base effects, without creating new axes or scaling poison by malice again. */
function recallThiefAxes(runtime: ThiefRuntime, cast: RuntimeCast<ThiefSkill>): void {
  const axes = [
    ...runtime.profession.core.spinningAxes.filter((axe) => axe.expiresAt > runtime.time),
    ...runtime.profession.core.outboundAxes
  ];
  // Returning packets own the recalled generation; later throws start a fresh ground/flight pool.
  runtime.profession.core.spinningAxes = [];
  runtime.profession.core.outboundAxes = [];
  const torment = cast.skill.id === ID.HARROWING_STORM;
  const assault = cast.skill.id === ID.ORCHESTRATED_ASSAULT;
  const anchor = assault ? cast.start : runtime.time;
  const offsets = assault ? ASSAULT_HIT_FROM_START : RECALL_HIT_FROM_RELEASE;
  const arrivals = axes.map((axe) => {
    const skill = runtime.helpers.skillsById.get(axe.skillId)!;

    const delay = skill.stealthAttack
      ? offsets.salvo
      : skill.id === ID.VENOMOUS_VOLLEY
        ? offsets.volley
        : offsets.spinning;
    return { skill, at: gw2Time(anchor + delay) };
  });
  // The fifth arriving projectile owns immobilize, even when a later-emitted Salvo returns first.
  arrivals.sort((a, b) => a.at - b.at);
  for (const [index, { skill, at }] of arrivals.entries()) {
    // The pool holds individual axes, while Volley's declaration describes all three; return only one projectile's share.
    const projectiles = skill.id === ID.VENOMOUS_VOLLEY ? 3 : 1;
    runtime.effects.emit({
      kind: 'profile',
      profile: skill,
      effects: skill.effects?.map((effect) => ({
        ...effect,
        // Impact refunds remain on returned packets; only casts create a new axe generation.
        ...(effect.type === 'strike' ? { coefficient: Number(effect.coefficient) / projectiles, hits: 1 } : {}),
        ...(effect.type === 'condition' ? { stacks: Number(effect.stacks) / projectiles } : {})
      })),
      skillWeaponFallback: WEAPON.AXE,
      attribution: {
        source: 'thief',
        sourceId: skill.id,
        skillId: skill.id,
        skillName: skill.name,
        actorType: ACTOR.PLAYER,
        activationId: cast.id,
        // Keep projectile ownership for damage and traits; the recall marker selects the returning-damage modifier.
        metadata: { recallSkillId: cast.skill.id }
      },
      transform: (event) => ({
        ...event,
        at,
        name: `${event.name} (Recall)`,
        offTarget: cast.command.offTarget
      })
    });
    // Recall adds its condition per returning axe; a target's condition cap can hide later applications in EVTC.
    runtime.effects.emit({
      kind: 'packet',
      event: buildThiefCondition(cast.skill, {
        at,
        activationId: cast.id,
        offTarget: cast.command.offTarget,
        condition: torment ? CONDITION.TORMENT : CONDITION.WEAKNESS,
        stacks: 1,
        duration: torment ? 2 : 1
      })
    });

    // Five returning hits trigger one immobilize; five is a threshold, not a cap on returning axes.
    if (index === 4)
      runtime.effects.emit({
        kind: 'packet',
        event: buildThiefCondition(cast.skill, {
          at,
          activationId: cast.id,
          offTarget: cast.command.offTarget,
          condition: CONDITION.IMMOBILIZED,
          stacks: 1,
          duration: 1.5
        })
      });
  }
}

/** Register the whole axe lifecycle so callers cannot omit landing, recall, or combat-entry expiry. */
export const thiefAxeLifecycle = {
  // Each press of axe 1 throws the live chain step, including after an earlier input is deleted or cancelled.
  resolveCastSkill(runtime, skill): ThiefSkill {
    if (skill.id === ID.VENOMOUS_VOLLEY && runtime.profession.core.cancelledAxeFollowupAt === runtime.time)
      return { ...skill, thiefPreservesAxeFollowup: true };

    if (skill.id !== ID.SPINNING_AXE_ID_71967) return skill;

    return requireSkill(runtime.helpers, runtime.autoattackController.read(skill.id));
  },
  onCastCancel(runtime, cast) {
    if (cast.skill.id === ID.SPINNING_AXE) runtime.profession.core.cancelledAxeFollowupAt = cast.effectiveEnd;
  },
  onCastStart(runtime, cast) {
    if (!cast.skill.independentCast) runtime.profession.core.cancelledAxeFollowupAt = null;
  },
  sideEffectHandlers: {
    'thief.ground-axe': grantThiefGroundAxe,
    'thief.recall-axes': scheduleThiefAxeRecall
  },
  onCombatStart: startThiefAxeExpiry,
  tasks: {
    [THIEF_AXE_LAND]: landThiefAxe,
    'thief.recall-axes'(runtime, data) {
      recallThiefAxes(runtime, (data as { cast: RuntimeCast<ThiefSkill> }).cast);
    }
  }
} satisfies RuntimeHooks<ThiefRuntimeState, ThiefSkill>;
