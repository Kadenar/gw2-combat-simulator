import { gw2Time } from '#gw2/platform/combat/clock.js';
import { gw2EffectExpiresAt } from '#gw2/platform/combat/effect-timing.js';
import { isInternalCooldownReady } from '#gw2/platform/combat/procs/registry.js';
import type { AlliedStrikeOpportunity } from '#gw2/platform/combat/state/allied-strikes.js';
import { isGw2PlayerActorEvent } from '#gw2/platform/combat/state/event-ownership.js';
import { ACTOR, BOON, CONDITION, RECIPIENT } from '#gw2/platform/constants.js';
import { requireSkillAction, type CustomSideEffectAction } from '#gw2/platform/effects/actions.js';
import { buildResolverCondition } from '#gw2/platform/effects/packet-builders.js';
import type { SkillEffect } from '#gw2/platform/effects/types.js';
import type { Gw2ResolverEvent } from '#gw2/platform/events/resolver-event.js';
import type { RuntimeCast } from '#gw2/platform/execution/cast-contracts.js';
import type { RuntimeHooks } from '#gw2/platform/profession-definition/runtime-hooks.js';
import { effectNumber, requireEffect, requireSkill } from '#gw2/platform/skills/balance-profiles.js';
import type { BalanceProfile, Skill } from '#gw2/platform/skills/types.js';
import { GUARDIAN_SKILL_IDS as ID, GUARDIAN_TRAIT_IDS as TRAIT } from '#gw2/professions/guardian/data/ids.js';
import {
  resolveAshes,
  type AshesSelection,
  type ResolvedAshes
} from '#gw2/professions/guardian/specializations/firebrand/ashes-tuning.js';
import {
  firebrandState,
  type AlliedAshesGrant,
  type AshesGrant,
  type AshesPool
} from '#gw2/professions/guardian/specializations/firebrand/state.js';
import type {
  GuardianResolverContext,
  GuardianResolverEvent,
  GuardianRuntime,
  GuardianRuntimeState,
  GuardianSkill
} from '#gw2/professions/guardian/types.js';
import { appendBatch, consumeBatchFromList } from '#kernel/resources/batch-list.js';
import { activeBatchCount, createBatch, type Batch } from '#kernel/resources/batch.js';

const ASHES = 'guardian.firebrand.ashes';

const FIREBRAND_ASHES_EXPIRE = 'guardian.firebrand.ashes-expiry';

const epilogueSource = { priority: 0, skillName: 'Epilogue: Ashes of the Just', name: 'Ashes of the Just' };

interface AshesGrantAdmission {
  readonly buff: SkillEffect;
}

interface AshesGrantRequest {
  readonly source: 'epilogue' | 'fervid-conviction';
  readonly cause: Gw2ResolverEvent;
  readonly charges: number;
  readonly allyCharges?: number;
  readonly lifetimeSeconds: number;
  readonly recipients: { readonly includesSelf: boolean; readonly maximumAllies: number };
}

/** Admission requires both the buff and a deliverable payload before proc claims; each spend resolves it again. */
export function resolveAshesGrantData(
  selection: AshesSelection,
  owner: BalanceProfile | Skill,
  action?: CustomSideEffectAction
): AshesGrantAdmission | undefined {
  const buff = requireEffect(owner, 'buff', 'ashes-of-the-just', action);
  const ashes = resolveAshes(selection);
  return buff && ashes ? { buff } : undefined;
}

/** Add charges in grant order. A new grant leaves earlier deadlines and the recipient's spend cooldown intact. */
export function grantAshes(runtime: GuardianRuntime, request: AshesGrantRequest): void {
  const expiresAt = gw2EffectExpiresAt(runtime.time, request.lifetimeSeconds);
  const state = firebrandState.from(runtime.profession);
  runtime.scheduleExpiry(FIREBRAND_ASHES_EXPIRE, expiresAt, undefined, { priority: 10 });

  // All personal and allied charges from one Swift Scholar refund share one trait activation.
  const source =
    request.source === 'epilogue'
      ? epilogueSource
      : {
          priority: 5,
          skillName: 'Fervid Conviction',
          name: 'Fervid Conviction',
          traitId: TRAIT.FERVID_CONVICTION,
          proc: runtime.effects.createProcActivation()
        };

  if (request.recipients.includesSelf) {
    const grant = { ...createBatch(request.charges, expiresAt), source };
    state.ashes.grants = appendBatch(state.ashes.grants, grant, runtime.time, { order: 'insertion' });
  }

  const allyCharges = request.allyCharges ?? request.charges;

  if (request.recipients.maximumAllies <= 0 || allyCharges <= 0) return;

  const batch = createBatch(allyCharges, expiresAt);
  // One strike opportunity per ally spends the oldest live grant and credits its original source.
  runtime.alliedStrikes.registerRecipients(
    (allyIndex, cause) => {
      const pool = (state.alliedAshes[allyIndex] ??= { grants: [], readyAt: 0 });
      pool.grants = appendBatch(
        pool.grants,
        { ...batch, cause, source, activationId: request.cause.activationId, triggeredBy: request.cause.skillName },
        runtime.time,
        { order: 'insertion' }
      );
      const current = () => firebrandState.from(runtime.profession).alliedAshes[allyIndex];
      const next = (at: number) => current().grants.find((grant) => activeBatchCount(grant, at) > 0);
      return {
        id: `ashes:${allyIndex}`,
        isActive: (at) => next(at) != null,
        causeAt: (at) => next(at)?.cause ?? null,
        trigger(opportunity) {
          const spent = spendAshesCharge(
            { catalog: runtime.helpers, traits: runtime.traits },
            current(),
            opportunity.at
          );

          if (!spent) return false;

          runtime.effects.emit({
            kind: 'packet',
            proc: spent.grant.source.proc,
            event: buildAshesBurningPacket(spent.resolved, { kind: 'ally', opportunity, grant: spent.grant })
          });
        }
      };
    },
    { maximumAllies: request.recipients.maximumAllies }
  );
}

/** Check readiness on the recipient before spending a charge, including the first charge after an empty pool. */
function spendAshesCharge<T extends Batch>(
  context: Parameters<typeof resolveAshes>[0],
  pool: AshesPool<T>,
  at: number
): { resolved: ResolvedAshes; grant: T } | undefined {
  if (!pool.grants.length || !isInternalCooldownReady(at, pool.readyAt)) return;

  const resolved = resolveAshes(context);

  if (!resolved) return;

  const grant = consumeBatchFromList(pool.grants, at);

  if (!grant) return;

  if (resolved.triggerIntervalSeconds > 0) pool.readyAt = gw2Time(at + resolved.triggerIntervalSeconds);

  return { resolved, grant };
}

type AshesTrigger =
  | {
      readonly kind: 'self';
      readonly strike: GuardianResolverEvent;
      readonly source: AshesGrant['source'];
      readonly icon?: string;
    }
  | { readonly kind: 'ally'; readonly grant: AlliedAshesGrant; readonly opportunity: AlliedStrikeOpportunity };

// Identity and payload construction are shared; causal fields remain trigger-specific.
function buildAshesBurningPacket(resolved: ResolvedAshes, trigger: AshesTrigger): Gw2ResolverEvent {
  return buildResolverCondition({
    ...ashesTriggerAttribution(trigger),
    source: 'guardian',
    sourceId: 'guardian.ashes-of-the-just',
    actorType: ACTOR.PLAYER,
    skillId: ID.ASHES_OF_THE_JUST,
    condition: CONDITION.BURNING,
    stacks: resolved.burning.stacks,
    duration: resolved.burning.baseDurationSeconds
  });
}

/** Preserve causal and display identity for each trigger without inheriting the triggering skill's payload. */
function ashesTriggerAttribution(trigger: AshesTrigger) {
  if (trigger.kind === 'ally') {
    const { grant, opportunity: proc } = trigger;
    const { source } = grant;
    return {
      at: proc.at,
      priority: source.priority,
      triggeredBy: grant.triggeredBy,
      skillName: source.skillName,
      traitId: source.traitId,
      activationId: `${grant.activationId}:ally:${proc.allyIndex}:${proc.activationId}`,
      name: `${source.name} - Ally ${proc.allyIndex} Burning`,
      metadata: { triggeredByAlly: proc.allyIndex }
    };
  }

  const { strike: event, source } = trigger;
  return {
    at: event.at,
    skillName: source.skillName,
    ...(source.traitId ? { traitId: source.traitId } : { procType: 'profession' as const, icon: trigger.icon }),
    name: `${source.name} - Burning`,
    activationId: event.activationId,
    causalOrder: event.causalOrder ?? event.eventOrder
  };
}

/** Consume exactly one eligible personal charge; condition settlement retains same-timestamp reaction ordering. */
export function reactToAshesHit(context: GuardianResolverContext, event: GuardianResolverEvent): void {
  if (!isGw2PlayerActorEvent(event) || !(Number(event.coefficient) > 0)) return;

  const spent = spendAshesCharge(
    { catalog: context.helpers, traits: context.traits },
    firebrandState.from(context.profession).ashes,
    event.at
  );

  if (spent) emitPersonalAshes(context, event, spent.resolved, spent.grant.source);
}

/** Inspect a single selected charge without installing or consuming live charges. */
export function emitAshesForInspection(context: GuardianResolverContext, event: GuardianResolverEvent): void {
  const resolved = resolveAshes({ catalog: context.helpers, traits: context.traits });

  if (resolved) emitPersonalAshes(context, event, resolved, epilogueSource);
}

/** Credit the granting source while retaining the consuming strike's activation and reaction order. */
function emitPersonalAshes(
  context: GuardianResolverContext,
  event: GuardianResolverEvent,
  resolved: ResolvedAshes,
  source: AshesGrant['source']
): void {
  const icon = context.helpers.skillsById.get(ID.ASHES_OF_THE_JUST)?.icon;
  context.effects.emit({
    kind: 'packet',
    settlement: 'reaction',
    proc: source.proc,
    event: buildAshesBurningPacket(resolved, { kind: 'self', strike: event, source, icon })
  });
  context.effects.emit({
    kind: 'announcement',
    announcement: {
      type: 'profession',
      name: 'Ashes of the Just',
      at: event.at,
      // Proc artwork belongs to Ashes; the consuming strike remains its trigger attribution.
      icon,
      sourceSkill: event.skillName
    }
  });
}

/** Accepted Ashes casts grant after 560 ms, without exposing charges at acceptance or waiting for animation end. */
export function startFirebrandAshes(runtime: GuardianRuntime, cast: RuntimeCast<GuardianSkill>): void {
  runtime.scheduleForCast(ASHES, gw2Time(cast.start + 0.56), cast);
}

/** The application boundary grants Might and installs the selected charge components together. */
function grantFirebrandAshes(runtime: GuardianRuntime, cast: RuntimeCast<GuardianSkill>): void {
  const event: Gw2ResolverEvent = {
    type: 'buff',
    at: runtime.time,
    source: 'guardian',
    sourceId: cast.skill.id,
    actorType: ACTOR.PLAYER,
    skillId: cast.skill.id,
    skillName: cast.skill.name,
    activationId: cast.id
  };
  const owner = requireSkill(runtime.helpers, ID.ASHES_OF_THE_JUST);
  const action = requireSkillAction(owner, 'grant');
  const might = requireEffect(owner, 'boon', BOON.MIGHT, action);

  // Keep the authored Might grant in profile expansion so reports retain its generation lineage.
  if (might)
    runtime.effects.emit({
      kind: 'profile',
      profile: owner,
      at: runtime.time,
      attribution: event,
      effects: [{ ...might, audience: { recipients: RECIPIENT.PARTY } }]
    });

  const admission = resolveAshesGrantData({ catalog: runtime.helpers, traits: runtime.traits }, owner, action);

  if (!admission) return;

  const duration = effectNumber(owner, admission.buff, 'duration');
  const charges = effectNumber(owner, admission.buff, 'stacks');
  grantAshes(runtime, {
    source: 'epilogue',
    cause: event,
    charges,
    lifetimeSeconds: duration,
    recipients: { includesSelf: true, maximumAllies: Infinity }
  });
  runtime.effects.emit({
    kind: 'packet',
    event: {
      ...event,
      at: runtime.time,
      name: 'Ashes of the Just',
      kind: 'ashes-of-the-just',
      stacks: charges,
      duration,
      audience: { recipients: RECIPIENT.PARTY }
    }
  });
}

const firebrandAshesTasks = {
  [ASHES](runtime: GuardianRuntime, data: unknown) {
    grantFirebrandAshes(runtime, (data as { cast: RuntimeCast<GuardianSkill> }).cast);
  },
  [FIREBRAND_ASHES_EXPIRE](runtime: GuardianRuntime) {
    const state = firebrandState.from(runtime.profession);
    // Tied strikes run before cleanup. Keep the cooldown even when the final grant expires.
    for (const pool of [state.ashes, ...Object.values(state.alliedAshes)])
      pool.grants = pool.grants.filter((grant) => grant.expiresAt > runtime.time);
  }
};

/** Registers scheduled Firebrand effect work with the Firebrand hook assembly. */
export const firebrandAshesLifecycle = { tasks: firebrandAshesTasks } satisfies RuntimeHooks<
  GuardianRuntimeState,
  GuardianSkill
>;
