/** Detailed reports retain finite boon yields without adding lineage to other simulation output. */
import {
  effectApplicationCount,
  MAX_EFFECT_EXPANSION,
  requireEffectExpansionCount,
  validateConditionExpansion,
  type EffectExpansionBudget
} from '#gw2/platform/effects/expansion-budget.js';
import type { EffectEventBase } from '#gw2/platform/effects/materializer.js';
import { materializeSkillEffectApplications } from '#gw2/platform/effects/materializer.js';
import type { SkillEffect } from '#gw2/platform/effects/types.js';
import type { MutablePacket, SimulationEvent, SimulationEventBase } from '#gw2/platform/events/events.js';
import type { Gw2ResolverEvent } from '#gw2/platform/events/resolver-event.js';
import type { BalanceProfile, Skill, SkillId } from '#gw2/platform/skills/types.js';
import { cloneData } from '#kernel/core/clone.js';
import type { WorkOwner } from '#kernel/execution/scheduling.js';

/** Attribution, duration sampling, and cancellation describe independent parts of one emission. */
export interface EffectDelivery {
  readonly cast?: {
    readonly activationId: string;
    readonly skillId: SkillId;
    /** Some mechanics give a derived strike its own combat roll identity. */
    readonly independentSourceStrike?: boolean;
    readonly effectiveEnd?: number;
    readonly offTarget?: boolean;
    /** Travel delay moves hostile applications without moving the cast's self effects or lifecycle. */
    readonly impactDelayMs?: number;
  };
  readonly cause?: Pick<
    Gw2ResolverEvent,
    'sourceId' | 'actorType' | 'activationId' | 'eventOrder' | 'causalOrder' | 'effectReaction'
  > | null;
  readonly owner?: WorkOwner;
  readonly priority?: number;
  /** The mechanic can name a triggering skill as its modifier context without changing the granting source. */
  readonly durationContext?: Gw2ResolverEvent;
}

/** Only callers retaining submitted events pay for detached, immutable receipts. */
interface EmissionOptions {
  readonly receipt?: boolean;
}

export type ProcActivation = NonNullable<SimulationEventBase['procActivation']>;

interface ProcEmissionOptions extends EmissionOptions {
  /** One activation owns every packet expanded by this emission; ordinary cast emissions leave this unset. */
  readonly proc?: true | { readonly count: number } | ProcActivation;
}

export interface PacketEmission extends EffectDelivery, ProcEmissionOptions {
  readonly kind: 'packet';
  readonly event: SimulationEventBase;
  /** An application inside the current reaction transaction must settle before the caller's next state query. */
  readonly settlement?: 'reaction';
}

export interface ProfileEmission extends EffectDelivery, ProcEmissionOptions {
  readonly kind: 'profile';
  /** Every expanded application settles inside the current reaction before the caller resumes. */
  readonly settlement?: 'reaction';
  readonly profile: Skill | BalanceProfile;
  readonly effects?: readonly SkillEffect[];
  /** Application order keeps repeated sibling effects paired, including simultaneous applications. */
  readonly order?: 'effect' | 'application';
  readonly at?: number;
  readonly fullEnd?: number;
  readonly attribution: EffectEventBase | ((effect: SkillEffect) => EffectEventBase);
  readonly skillWeaponFallback?: string;
  /** Mechanic-owned delivery fields are selected before shared validation and submission. */
  readonly transform?: (event: SimulationEventBase, effect: SkillEffect) => SimulationEventBase | null;
}

/** Mechanic-owned stack state published with an announcement after activation. */
export interface AnnouncedEffectState {
  readonly stacks: number;
  readonly maximumStacks: number;
}

export interface AnnouncementEmission extends EffectDelivery, EmissionOptions {
  readonly kind: 'announcement';
  readonly attribution?: EffectEventBase;
  /** A visible activation owns effect rows; timeline-only annotations do not add an event-log row. */
  readonly log?: boolean;
  readonly announcement: {
    readonly type: string;
    readonly name: string;
    readonly at: number;
    /** Distinguishes independent occurrences that share a timestamp and display text. */
    readonly occurrenceId?: string;
    readonly sourceSkill?: string;
    readonly detail?: string;
    readonly icon?: string;
    readonly cooldownReduction?: number | null;
    readonly expiresAt?: number | null;
    /** Publish mechanic-owned state only when no accepted buff packet already supplies its chart track. */
    readonly effectState?: AnnouncedEffectState;
  };
}

/** Every producer uses the same service; only payload authoring differs between a profile and a computed packet. */
export interface EffectEmissionService {
  /** Related emissions can share one service-owned activation without changing their combat delivery. */
  createProcActivation(count?: number): ProcActivation;
  emit(request: PacketEmission & { readonly receipt: true }): SimulationEvent;
  emit(request: ProfileEmission & { readonly receipt: true }): readonly SimulationEvent[];
  emit(request: AnnouncementEmission & { readonly receipt: true }): SimulationEvent;
  emit(request: PacketEmission | ProfileEmission | AnnouncementEmission): void;
}

/** Validate runtime callers as well as typed producers before assigning any proc identity. */
function procActivationCount(value: unknown): number | undefined {
  if (value === undefined) return undefined;

  if (value === true) return 1;

  if (
    typeof value === 'object' &&
    value !== null &&
    'count' in value &&
    typeof value.count === 'number' &&
    Number.isFinite(value.count) &&
    value.count > 0
  )
    return value.count;

  throw new TypeError('A proc emission requires true or a positive finite count.');
}

/** Freezes an object and everything it references. The seen set stops a cycle from recursing forever. */
function freezeNested(value: unknown, seen: WeakSet<object>): void {
  if (value == null || typeof value !== 'object' || seen.has(value)) return;

  seen.add(value);
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  for (let index = 0; index < keys.length; index += 1) freezeNested(record[keys[index]!], seen);
  Object.freeze(value);
}

/** Receipts detach nested payloads so retaining causality cannot mutate pending combat work. */
function immutableReceipt(event: SimulationEvent): SimulationEvent {
  const receipt = cloneData(event);
  // Most receipts are flat packets; allocate a cycle WeakSet only when a nested object appears.
  const record = receipt as Record<string, unknown>;
  const keys = Object.keys(record);
  let seen: WeakSet<object> | null = null;
  for (let index = 0; index < keys.length; index += 1) {
    const child = record[keys[index]!];

    if (child !== null && typeof child === 'object') {
      if (seen === null) {
        seen = new WeakSet();
        seen.add(receipt);
      }

      freezeNested(child, seen);
    }
  }

  return Object.freeze(receipt);
}

const EMPTY_DELIVERY: EffectDelivery & { readonly settlement?: 'reaction' } = Object.freeze({});

/** Retain only causal identity; a triggering event's report payload is not part of effect delivery. */
function deliverySnapshot(
  request: EffectDelivery & { readonly settlement?: 'reaction' }
): EffectDelivery & { readonly settlement?: 'reaction' } {
  const cause = request.cause;

  if (
    request.cast === undefined &&
    cause === undefined &&
    request.owner === undefined &&
    request.priority === undefined &&
    request.durationContext === undefined &&
    request.settlement === undefined
  )
    return EMPTY_DELIVERY;

  return {
    cast: request.cast ? { ...request.cast } : undefined,
    cause: cause
      ? {
          sourceId: cause.sourceId,
          actorType: cause.actorType,
          activationId: cause.activationId,
          eventOrder: cause.eventOrder,
          causalOrder: cause.causalOrder,
          effectReaction: cause.effectReaction ? { ...cause.effectReaction } : undefined
        }
      : cause,
    owner: request.owner ? { ...request.owner } : undefined,
    priority: request.priority,
    durationContext: request.durationContext ? cloneData(request.durationContext) : undefined,
    settlement: request.settlement
  };
}

/** Detach once and strip inherited yield/proc fields in place instead of spreading before cloning. */
function detachPreparedPayload(
  event: SimulationEventBase,
  procActivation: ProcActivation | undefined
): MutablePacket<SimulationEventBase> {
  if (event.metadata && ('procCount' in event.metadata || 'procActivation' in event.metadata))
    throw new TypeError('Effect metadata has unsupported fields for procs. Use the proc emission option.');

  const packet: MutablePacket<SimulationEventBase> = cloneData(event);

  if ('boonGeneration' in packet) delete packet.boonGeneration;

  if (procActivation !== undefined) packet.procActivation = procActivation;
  else if ('procActivation' in packet) delete packet.procActivation;

  return packet;
}

/** Expand authored effects once and submit computed and materialized packets to the same runtime boundary. */
export function createEffectEmissionService(host: {
  readonly collectBoonLineage: boolean;
  /** Score runs retain neither proc records nor executed event logs, so non-receipt announcements only validate. */
  readonly dropUnobservedAnnouncements?: boolean;
  readonly castStartedAt: (activationId: string) => number | undefined;
  readonly expansionBudget: EffectExpansionBudget;
  readonly now: () => number;
  readonly registerReaction: (profile: Skill | BalanceProfile, effect: SkillEffect) => number | undefined;
  readonly submit: (
    event: SimulationEventBase,
    delivery: EffectDelivery & { readonly settlement?: 'reaction' }
  ) => SimulationEvent;
  readonly announce: (request: AnnouncementEmission) => SimulationEvent;
  readonly validateUnobservedAnnouncement?: (request: AnnouncementEmission) => void;
}): EffectEmissionService {
  let generationSequence = 0;
  let procSequence = 0;
  const procActivations = new WeakSet();
  function createProcActivation(count = 1): ProcActivation {
    procActivationCount({ count });
    const activation = Object.freeze({ id: `proc:${++procSequence}`, count });
    procActivations.add(activation);
    return activation;
  }

  function resolveProcActivation(proc: unknown): ProcActivation | undefined {
    if (typeof proc === 'object' && proc !== null && 'id' in proc) {
      if (!procActivations.has(proc)) throw new TypeError('Proc activation must be created by this emission service.');

      return proc as ProcActivation;
    }

    const count = procActivationCount(proc);
    return count === undefined ? undefined : createProcActivation(count);
  }

  function emit(request: PacketEmission & { readonly receipt: true }): SimulationEvent;
  function emit(request: ProfileEmission & { readonly receipt: true }): readonly SimulationEvent[];
  function emit(request: AnnouncementEmission & { readonly receipt: true }): SimulationEvent;
  function emit(request: PacketEmission | ProfileEmission | AnnouncementEmission): void;
  function emit(
    request: PacketEmission | ProfileEmission | AnnouncementEmission
  ): SimulationEvent | readonly SimulationEvent[] | void {
    // Every ingress validates delivery policy before it can reserve or submit combat work.
    if (request.priority != null && !Number.isFinite(request.priority))
      throw new RangeError('Effect priority must be finite.');

    if (
      request.owner &&
      (typeof request.owner.id !== 'string' ||
        !request.owner.id ||
        !Number.isSafeInteger(request.owner.generation) ||
        request.owner.generation < 0)
    )
      throw new TypeError('Effect lifetime requires an owner id and a nonnegative safe integer generation.');

    const delivery = deliverySnapshot(request);

    if (request.kind === 'announcement') {
      host.expansionBudget.reserve(1, `announcement=${request.announcement.name}`);

      if (host.dropUnobservedAnnouncements && !request.receipt) {
        host.validateUnobservedAnnouncement?.(request);
        return undefined;
      }

      const event = host.announce({
        ...delivery,
        kind: 'announcement',
        log: request.log,
        attribution: request.attribution === undefined ? undefined : cloneData(request.attribution),
        announcement: cloneData(request.announcement)
      });
      return request.receipt ? immutableReceipt(event) : undefined;
    }

    // IDs belong to accepted emissions, not their cause or any packet copied by a producer.
    const procActivation = resolveProcActivation(request.proc);

    if (request.kind === 'packet') {
      host.expansionBudget.reserve(1, `packet=${request.event.type} source=${request.event.sourceId}`);
      // Only profile expansion establishes yield lineage; copied packets cannot inherit another emission's yield.
      const event = host.submit(detachPreparedPayload(request.event, procActivation), delivery);
      return request.receipt ? immutableReceipt(event) : undefined;
    }

    const effects = request.effects ?? request.profile.effects ?? [];
    const label = `${request.profile.name} (${request.profile.id})`;

    if (effects.length > MAX_EFFECT_EXPANSION)
      throw new RangeError(`${label} exceeds the effect expansion limit (${MAX_EFFECT_EXPANSION}).`);

    // Reserve the whole profile before attribution, reaction registration, transforms, allocation, or submission.
    let count = 0;
    for (const effect of effects) {
      const effectLabel = `${label} effect=${effect.type}/${effect.name ?? '<unnamed>'}`;
      count += effectApplicationCount(effect, effectLabel);
      requireEffectExpansionCount(count, label);
      validateConditionExpansion(effect, effectLabel);
    }

    host.expansionBudget.reserve(count, label);
    const at = request.at ?? host.now();
    const occurrenceId = host.collectBoonLineage ? `generation:${++generationSequence}` : '';
    const events: SimulationEvent[] | undefined = request.receipt ? [] : undefined;
    const materialize = (effect: SkillEffect) => {
      const batchId = host.collectBoonLineage ? `generation:${++generationSequence}` : '';
      const applications = materializeSkillEffectApplications({
        skill: request.profile,
        effect,
        reactionGroup: effect.reactions === undefined ? undefined : host.registerReaction(request.profile, effect),
        start: at,
        fullEnd: request.fullEnd ?? at,
        baseEvent: typeof request.attribution === 'function' ? request.attribution(effect) : request.attribution,
        skillWeaponFallback: request.skillWeaponFallback
      });
      return { batchId, applications };
    };

    // Keep the planned batch size even when a transform omits applications, so incomplete yields stay detectable.
    const submit = (
      event: SimulationEventBase,
      effect: SkillEffect,
      batchId: string,
      applicationIndex: number,
      expectedApplications: number
    ) => {
      const packet = request.transform ? request.transform(event, effect) : event;

      if (packet) {
        const payload = detachPreparedPayload(packet, procActivation);

        if (host.collectBoonLineage && (payload.type === 'buff' || payload.type === 'boon_extension')) {
          const ownCast = request.cast && payload.traitId == null && payload.sourceId === request.cast.skillId;
          payload.boonGeneration = {
            activationId: ownCast ? request.cast.activationId : occurrenceId,
            at: ownCast ? (host.castStartedAt(request.cast.activationId) ?? at) : at,
            batchId,
            applicationIndex,
            expectedApplications
          };
        }

        const submitted = host.submit(payload, delivery);

        if (events) events.push(immutableReceipt(submitted));
      }
    };

    // Interleave before submission so sibling conditions precede the next simultaneous strike's reactions.
    if (request.order === 'application') {
      const batches = effects.map(materialize);
      const maximum = Math.max(0, ...batches.map((batch) => batch.applications.length));
      for (let index = 0; index < maximum; index += 1)
        for (let effectIndex = 0; effectIndex < effects.length; effectIndex += 1) {
          const { batchId, applications } = batches[effectIndex];
          const application = applications[index];

          if (application) submit(application.event, effects[effectIndex], batchId, index + 1, applications.length);
        }
    } else {
      // Ordinary profiles retain declaration-order settlement and attribution reads between effects.
      for (const effect of effects) {
        const { batchId, applications } = materialize(effect);
        for (let index = 0; index < applications.length; index++)
          submit(applications[index].event, effect, batchId, index + 1, applications.length);
      }
    }

    return events ? Object.freeze(events) : undefined;
  }

  return Object.freeze({ emit, createProcActivation });
}
