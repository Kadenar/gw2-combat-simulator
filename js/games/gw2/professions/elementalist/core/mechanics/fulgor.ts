/** Landed spear strikes extend one target debuff; accrued damage settles on the shared damage clock. */
import { gw2Time } from '#gw2/platform/combat/clock.js';
import { ACTOR } from '#gw2/platform/constants.js';
import { sideEffectAmount } from '#gw2/platform/effects/action-dispatch.js';
import type { ActionContext, CustomSideEffectAction } from '#gw2/platform/effects/actions.js';
import { buildResolverStrike } from '#gw2/platform/effects/packet-builders.js';
import type { Gw2ResolverEvent } from '#gw2/platform/events/resolver-event.js';
import { effectNumber, requireEffect } from '#gw2/platform/skills/balance-profiles.js';
import type { ElementalistRuntime, ElementalistSkill } from '#gw2/professions/elementalist/types.js';
import { roundHalfToEven } from '#kernel/core/numeric.js';

/** One debuff retains its source and unpaid duration until the final payout. */
export interface FulgorDebuff {
  readonly event: Gw2ResolverEvent;
  readonly base: number;
  readonly scaling: number;
  expiresAt: number;
  settledThrough: number;
  unpaidSeconds: number;
  nextPulseAt: number;
  wakeAt: number | null;
}

const TASK = 'elementalist.fulgor-pulse';

/** The first landed strike replaces the hidden Seethe window; later hits of that cast cannot refresh it. */
export function updateFulgorSeethe(
  context: ElementalistRuntime,
  trigger: ActionContext<ElementalistSkill>,
  action: CustomSideEffectAction
): void {
  if (trigger.kind !== 'effect' || trigger.trigger.on !== 'damage.resolved')
    throw new TypeError('Fulgor empowerment requires a resolved strike.');

  if (action.amount === undefined) throw new TypeError('Fulgor empowerment requires a duration.');

  const factor = trigger.trigger.event.metadata?.elementalistSeetheDamageFactor;
  context.profession.core.fulgorSeethe =
    factor === undefined
      ? null
      : {
          expiresAt: gw2Time(context.time + sideEffectAmount(context, action.amount, trigger.skill)),
          factor
        };
}

function schedule(context: ElementalistRuntime, debuff: FulgorDebuff): void {
  const at = debuff.expiresAt > context.time ? Math.min(debuff.nextPulseAt, debuff.expiresAt) : debuff.nextPulseAt;

  if (debuff.wakeAt === at) return;

  const owner = { id: TASK, generation: 0 };
  context.cancelOwner(owner);
  debuff.wakeAt = at;
  context.schedule(TASK, at, null, owner);
}

/** Application comes only from accepted direct strikes, so misses cannot cancel or extend existing damage. */
export function applyFulgor(
  context: ElementalistRuntime,
  trigger: ActionContext<ElementalistSkill>,
  action: CustomSideEffectAction
): void {
  if (trigger.kind !== 'effect' || trigger.trigger.on !== 'damage.resolved')
    throw new TypeError('Fulgor requires a resolved strike.');

  const pulse = requireEffect(trigger.skill, 'strike', 'Fulgor', action);

  if (!pulse) return;

  if (action.amount === undefined) throw new TypeError('Fulgor requires an application duration.');

  const duration = sideEffectAmount(context, action.amount, trigger.skill);

  if (!(duration > 0) || context.deathTime != null) return;

  let debuff = context.profession.core.fulgor;

  if (!debuff) {
    debuff = context.profession.core.fulgor = {
      event: buildResolverStrike({
        at: context.time,
        source: trigger.skill.name,
        sourceId: trigger.skill.id,
        skillName: trigger.skill.name,
        skillId: trigger.skill.id,
        actorType: ACTOR.EFFECT,
        ownerActorType: ACTOR.PLAYER,
        activationId: trigger.trigger.event.activationId,
        damageBreakdownName: pulse.damageBreakdownName,
        metadata: { elementalistFulgorDamageOverTime: true },
        coefficient: 0,
        canCrit: false
      }),
      expiresAt: context.time,
      settledThrough: context.time,
      unpaidSeconds: 0,
      base: effectNumber(trigger.skill, pulse, 'flatStrikeBase'),
      scaling: effectNumber(trigger.skill, pulse, 'flatStrikePowerCoeff'),
      nextPulseAt: context.combat.nextDamagePulseAt(context.time),
      wakeAt: null
    };
  } else if (debuff.expiresAt <= context.time) {
    // A reapplication may precede the old tail's payout; retain its duration without accruing across the gap.
    accrue(context, debuff);
    debuff.settledThrough = context.time;
  }

  debuff.expiresAt = gw2Time(Math.max(context.time, debuff.expiresAt) + duration);
  schedule(context, debuff);
}

/** Expiry preserves unpaid duration without sampling Power or accruing across inactive gaps. */
function accrue(context: ElementalistRuntime, debuff: FulgorDebuff): void {
  const through = Math.min(context.time, debuff.expiresAt);

  if (through <= debuff.settledThrough) return;

  debuff.unpaidSeconds += gw2Time(through - debuff.settledThrough);
  debuff.settledThrough = through;
}

/** Extensions share one debuff payout; expiry stops accrual while retaining its unpaid remainder. */
export function pulseFulgor(context: ElementalistRuntime): void {
  const debuff = context.profession.core.fulgor;

  if (!debuff || debuff.wakeAt !== context.time) return;

  debuff.wakeAt = null;

  if (context.deathTime != null) {
    context.profession.core.fulgor = null;
    return;
  }

  accrue(context, debuff);

  if (context.time === debuff.nextPulseAt) {
    // Even expired tails use Power and the hidden Seethe window at payout time.
    const power = context.combat.statsAt(context.time, debuff.event).power;
    const seethe = context.profession.core.fulgorSeethe;
    const factor = seethe && context.time < seethe.expiresAt ? seethe.factor : 1;
    const damage = roundHalfToEven(debuff.unpaidSeconds * (debuff.base + debuff.scaling * power) * factor);
    debuff.unpaidSeconds = 0;

    if (damage > 0)
      context.effects.emit({ kind: 'packet', event: { ...debuff.event, at: context.time, flatDamage: damage } });

    if (debuff.expiresAt <= context.time) {
      context.profession.core.fulgor = null;
      return;
    }

    debuff.nextPulseAt = context.combat.nextDamagePulseAt(context.time);
  }

  schedule(context, debuff);
}
