/** Admit combat packets and resolve them against the target and their lifetime owner. */
import { isStandardBoon, normalizeBoonDuration } from '#gw2/platform/combat/boons.js';
import { gw2Time } from '#gw2/platform/combat/clock.js';
import type { LiveEffects } from '#gw2/platform/combat/live-effects.js';
import { skillForEvent } from '#gw2/platform/combat/query/runtime-query.js';
import { targetHealthReached } from '#gw2/platform/combat/state/target-health.js';
import {
  isCombatEntryEvent,
  isHostileTargetEvent,
  isPrecombatTargetEffect,
  missesTarget
} from '#gw2/platform/combat/state/targets.js';
import { fieldDescriptors, finisherDescriptors } from '#gw2/platform/combos/descriptors.js';
import type { Gw2ComboController } from '#gw2/platform/combos/resolution.js';
import { produceRuntimeCombos } from '#gw2/platform/combos/runtime.js';
import { prepareGw2ComboEvent } from '#gw2/platform/combos/validation.js';
import { ACTOR, BOON, type BoonId } from '#gw2/platform/constants.js';
import { type AnnouncementEmission, type EffectDelivery } from '#gw2/platform/effects/emission.js';
import { assertSimulationEvent, type MutablePacket, type SimulationEventBase } from '#gw2/platform/events/events.js';
import type { PacketIdentity } from '#gw2/platform/events/identity.js';
import { normalizeEffectMetadata } from '#gw2/platform/events/metadata.js';
import type { Gw2ResolverEvent } from '#gw2/platform/events/resolver-event.js';
import {
  createEffectOwnershipContext,
  createSelectedContentContext
} from '#gw2/platform/profession-definition/runtime-context.js';
import type { RuntimeProfession } from '#gw2/platform/profession-definition/runtime-contract.js';
import { gw2ResolverBoonDuration } from '#gw2/platform/resolver/boon-duration.js';
import type { Gw2ConditionResolution } from '#gw2/platform/resolver/condition-resolution.js';
import { snapshotActivePlayerBuffs } from '#gw2/platform/resolver/damage-diagnostics.js';
import { createGw2ResolverEventHandlers } from '#gw2/platform/resolver/event-handlers.js';
import { createGw2HitResolution } from '#gw2/platform/resolver/hit-resolution.js';
import type {
  Gw2ResolverDispatchArgs,
  Gw2ResolverReactionRegistry,
  Gw2ResolverReactionResult
} from '#gw2/platform/resolver/types.js';
import { weaponStrengthProfileIdForEvent } from '#gw2/platform/resolver/weapon-strength-resolution.js';
import type { RuntimeExecution } from '#gw2/platform/simulation/run-contract.js';
import type { Gw2Runtime } from '#gw2/platform/simulation/runtime-state.js';
import type { RuntimeWork, WorkInput } from '#gw2/platform/simulation/work-contract.js';
import { HandlerRegistry, OBSERVABLE_EVENT_HANDLER } from '#kernel/events/handler-registry.js';

const OFF_TARGET_PRECAST_BOONS: readonly BoonId[] = Object.freeze([BOON.SWIFTNESS, BOON.AEGIS]);

/** Derived copies cannot reuse the parent's declaration, including after serialization or deferral. */
function withoutInheritedReaction(event: SimulationEventBase, cause?: EffectDelivery['cause']): SimulationEventBase {
  if (
    event.effectReaction &&
    cause?.effectReaction &&
    event.effectReaction.group === cause.effectReaction.group &&
    event.effectReaction.packet === cause.effectReaction.packet
  ) {
    const { effectReaction: _inherited, ...derived } = event;
    return derived;
  }

  return event;
}

interface DeliveryHost {
  readonly liveEffects: Pick<LiveEffects, 'grant' | 'extend'>;
  readonly combo: Gw2ComboController;
  readonly makeWork: (input: WorkInput<RuntimeWork>) => RuntimeWork;
  enqueueWork(work: RuntimeWork): void;
  identify<E extends PacketIdentity>(event: E): E;
  reactionParent(event: PacketIdentity): number | undefined;
  eventOrder(): number;
  allocateIdentity<E extends PacketIdentity>(event: E): E;
  assignIdentity<E extends PacketIdentity>(event: E): E;
  withCause<R>(cause: Gw2ResolverEvent | null, run: () => R): R;
  observePacket(event: Gw2ResolverEvent): void;
  weaponSwap?(event: Gw2ResolverEvent): void;
}

/** Admission and resolution share packet metadata, preparation timing, and lethal-target settlement. */
export function createEffectDelivery<T extends object>(
  runtime: Gw2Runtime<T>,
  profession: RuntimeProfession<T>,
  execution: RuntimeExecution<T>,
  conditions: Readonly<Gw2ConditionResolution>,
  reactions: Gw2ResolverReactionRegistry,
  host: DeliveryHost
) {
  const { config, queue } = runtime;
  const ownershipContext = createEffectOwnershipContext(profession.catalog);
  // Duration policy is sampled at application through selected-content queries, never a mutable resolver context.
  const boonDurationContext = createSelectedContentContext(runtime.traits, profession.catalog);
  const { makeWork, enqueueWork, identify, reactionParent, withCause } = host;
  const executed: Gw2ResolverEvent[] = [];
  // Detailed and damage runs retain execution history; observations needs only procs, and score needs none.
  function recordExecuted(event: Gw2ResolverEvent): void {
    if (runtime.output === 'score' || (runtime.output === 'observations' && event.type !== 'proc')) return;

    executed.push(event);
  }

  const preparedCombos = new WeakSet<Gw2ResolverEvent>();
  const offTargetPrecasts = new Set<string>();
  const packetDelivery = new WeakMap<Gw2ResolverEvent, EffectDelivery>();
  const deferredWeaponSets = new WeakMap<Gw2ResolverEvent, number>();
  let announcementOrder = 0;
  let derivedActivationOrder = 0;
  let lethalActivation: string | undefined;
  // Validate final annotations once, after preparation has selected the packet payload.
  function withValidatedMetadata(event: SimulationEventBase): SimulationEventBase {
    if (event.metadata === undefined) return event;

    return { ...event, metadata: normalizeEffectMetadata(event.metadata, profession.catalog.metadataFields) };
  }

  /** Prepare against the live target while selecting equipped strength from the set that submitted the packet. */
  function prepareEvent(event: SimulationEventBase, sourceWeaponSet: number): SimulationEventBase | null {
    const prepared = profession.prepareEvent ? profession.prepareEvent(runtime.mechanics, event) : event;

    if (
      prepared?.weaponStrengthSource !== 'equipped' ||
      prepared.weaponStrengthProfileId != null ||
      prepared.weaponStrength != null
    )
      return prepared;

    const profileId = weaponStrengthProfileIdForEvent(prepared, {
      skill: skillForEvent(profession.catalog, prepared) ?? null,
      activeWeaponSet: sourceWeaponSet,
      config
    });
    return profileId ? { ...prepared, weaponStrengthProfileId: profileId } : prepared;
  }

  const handlers = new HandlerRegistry<Gw2Runtime<T>, Gw2ResolverEvent>()
    .registerAll(
      createGw2ResolverEventHandlers({
        liveEffects: host.liveEffects,
        combo: host.combo,
        hitResolution: createGw2HitResolution({ activeBuffs: () => snapshotActivePlayerBuffs(runtime, profession) }),
        conditions: { ...conditions, applyCondition: (_context, event) => applyConditionNow(event) },
        reactions
      })
    )
    .registerAll({
      action_update(context, update) {
        // Gameplay history owns lifecycle updates in every output mode; reporting only observes the same fact.
        context.observations.updateAction(update.activationId, {
          endsAt: update.endsAt,
          interrupted: update.interrupted
        });
      },
      'relic.activate'(context, event) {
        // Delayed relic activations own their state only when this queue packet executes.
        context.relic.activate(context, event);
      }
    })
    .registerAll(
      Object.fromEntries(
        Object.entries(profession.eventHandlers ?? {}).map(([type, handler]) => [
          type,
          // Preserve marker identity while binding stateful handlers to the same per-run author capability.
          handler === OBSERVABLE_EVENT_HANDLER
            ? OBSERVABLE_EVENT_HANDLER
            : (_context: Gw2Runtime<T>, event: Gw2ResolverEvent) => handler(runtime.mechanics, event)
        ])
      )
    );

  function fromOffTargetPrecast(event: SimulationEventBase): boolean {
    return (
      (event.activationId != null && offTargetPrecasts.has(event.activationId)) ||
      (event.offTarget === true && !runtime.engagement.preparationComplete())
    );
  }

  function submitEffect(
    input: SimulationEventBase,
    delivery: EffectDelivery & { settlement?: 'reaction' }
  ): Gw2ResolverEvent {
    const cause = delivery.cause;
    let event = withoutInheritedReaction(input, cause);

    // Direct evaluation admits only the selected owner's payload and explicit environmental assumptions.
    if (!execution.acceptsEffect(event)) return identify(assertSimulationEvent(event));

    // Mutate delivery defaults onto the freshly detached packet owned by emission instead of stacking spread copies.
    const mutable: MutablePacket<SimulationEventBase> = event;

    if (delivery.cast) {
      if (!Object.hasOwn(mutable, 'activationId'))
        mutable.activationId =
          delivery.cast.independentSourceStrike && event.type === 'damage' && event.sourceId !== delivery.cast.skillId
            ? `${delivery.cast.activationId}:effect:${event.sourceId}`
            : delivery.cast.activationId;

      if (!Object.hasOwn(mutable, 'offTarget')) mutable.offTarget = delivery.cast.offTarget;
    }

    // Apply travel after cast eligibility, once at admission, so custom packets land before their derived reactions.
    let at = gw2Time(event.at);
    const cancelledByCast =
      delivery.cast?.effectiveEnd != null &&
      // Committed actor lifetimes explicitly use Infinity to allow their independent follow-up work.
      delivery.cast.effectiveEnd !== Infinity &&
      at > gw2Time(delivery.cast.effectiveEnd) &&
      event.persistsAfterInterrupt !== true;

    if (delivery.cast?.impactDelayMs && isHostileTargetEvent(event)) {
      at = gw2Time(event.at + delivery.cast.impactDelayMs / 1000);
      mutable.at = at;
    }

    if (cause) {
      if (!Object.hasOwn(mutable, 'activationId'))
        mutable.activationId =
          event.type === 'damage' && (event.sourceId !== cause.sourceId || event.actorType !== cause.actorType)
            ? `effect:derived:${++derivedActivationOrder}`
            : cause.activationId;

      // Authored fields, including explicit undefined, retain precedence over inherited identity.
      if (!Object.hasOwn(mutable, 'causalOrder')) mutable.causalOrder = cause.causalOrder ?? cause.eventOrder;

      if (!Object.hasOwn(mutable, 'parentEventOrder')) mutable.parentEventOrder = cause.eventOrder;
    }

    if (delivery.priority != null) mutable.priority = delivery.priority;

    // Traits can omit targeting and pulses can outlast preparation. Both follow the originating cast.
    if (
      event.type === 'action' &&
      event.offTarget === true &&
      event.activationId &&
      !runtime.engagement.preparationComplete()
    )
      offTargetPrecasts.add(event.activationId);

    if ((event.type === 'buff' || event.type === 'boon_extension') && fromOffTargetPrecast(event)) {
      if (isStandardBoon(event.kind) && !OFF_TARGET_PRECAST_BOONS.includes(event.kind))
        return identify(assertSimulationEvent(event));

      // Keep a multi-boon extension as one event so it triggers reactions and earns credit only once.
      if (event.type === 'boon_extension' && !event.kind) mutable.extensionKinds = OFF_TARGET_PRECAST_BOONS;
    }

    // Future boons and owned packets reserve identity now, then prepare from live application state.
    const owner = delivery.owner ?? profession.effectOwner?.(ownershipContext, event);

    if (owner) {
      if (typeof owner.id !== 'string' || !owner.id || !Number.isSafeInteger(owner.generation) || owner.generation < 0)
        throw new TypeError('Effect lifetime requires an owner id and a nonnegative safe integer generation.');

      delivery = { ...delivery, owner };
    }

    // Encounter packets must sample the target at delivery, after any intervening phase transition.
    const deferPreparation = (owner != null || event.type === 'buff' || runtime.encounter != null) && at > runtime.time;
    const sourceWeaponSet = runtime.activeWeaponSet;
    const prepared = cancelledByCast || deferPreparation ? event : prepareEvent(event, sourceWeaponSet);
    const beforeValidation = prepared ?? event;
    // Track whether the packet is still exclusively our freshly cloned instance so identity assignment can mutate in place.
    const detachedPacket = prepared === event;
    // Deferred packets are validated after their live preparation at dispatch.
    const normalized = prepareGw2ComboEvent(deferPreparation ? event : withValidatedMetadata(beforeValidation));
    const canMutate = detachedPacket && normalized === event;
    event = normalized;

    if (event.kind === 'internal') throw new TypeError('Internal work must use the work factory.');

    const finalAt = Object.is(event.at, at) ? at : gw2Time(event.at);
    // Reserve before validation/admission so suppressed submissions retain their place in causal ordering.
    let identified: MutablePacket<SimulationEventBase>;

    if (canMutate) {
      identified = host.assignIdentity(event);
      identified.at = finalAt;
    } else {
      identified = host.allocateIdentity(event);

      if (!Object.is(identified.at, finalAt)) identified.at = finalAt;
    }

    const packet = assertSimulationEvent(identified);

    if (packet.at < runtime.time) throw new RangeError('Events cannot backdate the live clock.');

    if (!handlers.has(packet.type)) throw new TypeError(`No event handler registered for ${packet.type}.`);

    runtime.boonReport?.plan(packet, cancelledByCast || prepared === null);

    if (!cancelledByCast && prepared !== null) host.observePacket(packet);

    if (prepared !== null && !cancelledByCast) {
      packetDelivery.set(packet, delivery);

      if (deferPreparation) deferredWeaponSets.set(packet, sourceWeaponSet);

      if (delivery.settlement === 'reaction') {
        // A reaction transaction exposes its accepted application before the caller's next query, while its queued children remain pending.
        if (
          (packet.type !== 'condition' && packet.type !== 'buff' && packet.type !== 'boon_extension') ||
          packet.at !== runtime.time
        )
          throw new RangeError('Reaction settlement requires a condition, buff, or boon extension at the live clock.');

        withCause(packet, () => {
          if (packet.type === 'condition') applyConditionNow(packet);
          // Buffs and extensions settle immediately through the shared path so history records each application once.
          else dispatchEvent(packet);
        });
      } else queue.enqueue(packet);
    }

    // Callers can retain causality without mutating queued ordering or future combat state.
    return packet;
  }

  function announceEffect(request: AnnouncementEmission): Gw2ResolverEvent {
    const { announcement } = request;
    const at = gw2Time(announcement.at);

    // Retrospective timeline annotations describe completed combat; visible activations must respect the live clock.
    if (at < runtime.time && request.log) throw new RangeError('Visible announcements cannot backdate the live clock.');

    const event = assertSimulationEvent(
      withValidatedMetadata({
        ...(request.cast ? { activationId: request.cast.activationId, offTarget: request.cast.offTarget } : {}),
        ...request.attribution,
        source: request.attribution?.source ?? announcement.type,
        sourceId: request.attribution?.sourceId ?? announcement.name,
        actorType: request.attribution?.actorType ?? ACTOR.EFFECT,
        type: 'proc',
        procType: announcement.type,
        name: announcement.name,
        at,
        sourceSkill: announcement.sourceSkill,
        detail: announcement.detail,
        icon: announcement.icon,
        cooldownReduction: announcement.cooldownReduction ?? undefined,
        eventOrder: --announcementOrder,
        causalOrder: request.cause?.causalOrder ?? queue.currentCausalOrder ?? host.eventOrder(),
        ...((request.cause?.eventOrder ?? reactionParent({ type: 'proc', ...request.attribution })) != null
          ? { parentEventOrder: request.cause?.eventOrder ?? reactionParent({ type: 'proc', ...request.attribution }) }
          : {})
      })
    );
    const cancelled =
      request.cast?.effectiveEnd != null &&
      request.cast.effectiveEnd !== Infinity &&
      gw2Time(at) > gw2Time(request.cast.effectiveEnd);

    if (cancelled) return event;

    // An owned activation at the current instant must remain cancellable until its heap turn.
    if (at < runtime.time || (at === runtime.time && !request.owner)) publishAnnouncement(request, event);
    else
      enqueueWork(
        makeWork({
          type: 'runtime.announcement',
          at,
          priority: request.priority ?? 0,
          owner: request.owner,
          payload: { request, event }
        })
      );

    return event;
  }

  /** Validate score-mode announcements that have no proc/log observer without building or queueing a proc packet. */
  function validateUnobservedAnnouncement(request: AnnouncementEmission): void {
    const { announcement } = request;
    const at = gw2Time(announcement.at);

    if (at < runtime.time && request.log) throw new RangeError('Visible announcements cannot backdate the live clock.');

    if (request.attribution?.metadata !== undefined)
      normalizeEffectMetadata(request.attribution.metadata, profession.catalog.metadataFields);
  }

  function publishAnnouncement(request: AnnouncementEmission, event: Gw2ResolverEvent): void {
    const info = request.announcement;
    runtime.procRecorder?.record(info, runtime.deathTime);

    if (request.log) recordExecuted(event);
  }

  // Both callers supply admitted packets: reaction settlement and the queued condition handler.
  function applyConditionNow(event: SimulationEventBase) {
    // Immediate derived applications obey the same live clock and target gates as queued applications.
    if (gw2Time(event.at) !== runtime.time) throw new RangeError('Immediate conditions must apply at the live clock.');

    if (
      ('offTarget' in event && event.offTarget === true) ||
      runtime.deathTime != null ||
      runtime.encounter?.damageable === false ||
      !runtime.engagement.hostileEffectsAllowed(runtime.time)
    )
      return [];

    // Immediate applications never pass through the queue, so they take their identity here.
    return conditions.applyCondition(runtime, identify(event));
  }

  function dispatchEvent(event: Gw2ResolverEvent): void {
    // Shared condition pulses bypass deferred preparation, boon scaling, combos, and executed-event history.
    if (event.type === 'condition_buffer' && !deferredWeaponSets.has(event)) {
      handlers.dispatch(event, runtime);
      return;
    }

    if (event.type === 'condition_tick' && event.offTarget !== true && !deferredWeaponSets.has(event)) {
      if (runtime.deathTime != null && event.at !== runtime.deathTime) return;

      handlers.dispatch(event, runtime);

      if (
        runtime.deathTime == null &&
        (runtime.encounter ? runtime.encounter.deathTime !== null : targetHealthReached(config, runtime, 0))
      ) {
        runtime.deathTime = event.at;
        lethalActivation = event.activationId;
      }

      return;
    }

    const sourceWeaponSet = deferredWeaponSets.get(event);

    if (sourceWeaponSet !== undefined) {
      deferredWeaponSets.delete(event);
      const reserved = event;
      const prepared = prepareEvent(event, sourceWeaponSet);

      if (prepared === null) {
        runtime.boonReport?.reject(reserved);
        return;
      }

      // Preparation cannot reserve another queue position or detach the packet from its original cause.
      event = assertSimulationEvent({
        ...prepareGw2ComboEvent(withValidatedMetadata(prepared)),
        eventOrder: reserved.eventOrder,
        causalOrder: reserved.causalOrder
      });
      const delivery = packetDelivery.get(reserved);

      if (delivery) packetDelivery.set(event, delivery);
    }

    // Every boon samples live modifiers exactly once at application, retaining its reserved queue position.
    const delivery = packetDelivery.get(event);

    if (event.type === 'buff') {
      if (isStandardBoon(event.kind ?? '')) {
        const baseDuration = event.duration ?? 0;
        const scaledDuration = gw2ResolverBoonDuration(
          runtime,
          delivery?.durationContext ? { ...delivery.durationContext, at: event.at } : event,
          event.kind ?? '',
          baseDuration,
          { fixedDuration: event.fixedDuration === true }
        );
        event = {
          ...event,
          duration:
            event.fixedDuration === true
              ? scaledDuration
              : (profession.boonDuration?.(boonDurationContext, event, baseDuration, scaledDuration) ?? scaledDuration)
        };
      }

      event = normalizeBoonDuration(event);
    } else if (event.type === 'boon_extension') {
      event = normalizeBoonDuration(event);
    }

    // Inherited combat boundaries remain pending until their queued marker actually executes.
    if (event.type === 'combat_start') runtime.engagementController.dispatchMarker(event.at);

    // Actual finishers settle before their owning hit samples attributes and critical chance.
    // Requeue the same hit once, retaining its identity and position after the higher-priority combo chain.
    if (
      event.type === 'damage' &&
      !preparedCombos.has(event) &&
      (fieldDescriptors(profession.catalog, event).length || finisherDescriptors(profession.catalog, event).length)
    ) {
      preparedCombos.add(event);
      produceRuntimeCombos(runtime, profession.catalog, event);
      queue.enqueue(event);
      return;
    }

    const hostile = isHostileTargetEvent(event) || event.type === 'combo_finisher' || event.comboId != null;
    const precombat = !runtime.engagement.hostileEffectsAllowed(event.at);

    if (missesTarget(event) || (precombat && isPrecombatTargetEffect(event) && event.type !== 'condition_tick')) {
      // Preserve attempted packets for targeting edits; only resolved rows contribute damage.
      recordExecuted(event);

      // Relics may accept non-damaging preparation strikes without running damage or critical-hit reactions.
      if (precombat && event.type === 'damage' && !missesTarget(event) && runtime.encounter?.damageable !== false)
        runtime.relic.precombatStrike?.(runtime, event, skillForEvent(runtime.helpers, event));

      // A missed finisher can still grant an aura. Combo boons follow the finisher's targeting.
      if (runtime.deathTime == null && !preparedCombos.has(event))
        produceRuntimeCombos(runtime, profession.catalog, event);

      return;
    }

    if (runtime.deathTime != null && hostile) {
      const lethalSibling =
        event.type === 'damage' && lethalActivation != null && event.activationId === lethalActivation;

      if (event.at !== runtime.deathTime || (!lethalSibling && event.type !== 'condition_tick')) {
        return;
      }
    }

    // Eligible opening packets need initialized encounter targets even before the marker drains.
    // Explicit producers still start exactly once on marker dispatch, after preparation completes.
    if (!precombat && isCombatEntryEvent(event)) {
      const triggerCombatStart = runtime.engagementController.acceptEntry(event.at, event.type === 'combat_start');
      runtime.encounter?.begin(event.at);

      if (triggerCombatStart) execution.combatStart?.(runtime);
    }

    // Invulnerability blocks target resolution, not attempted packets or their field/finisher self effects.
    // Existing condition clocks still age; accepted-hit and disable reactions remain behind this gate.
    if (runtime.encounter?.damageable === false && isHostileTargetEvent(event) && event.type !== 'condition_tick') {
      recordExecuted(event);

      if (!preparedCombos.has(event)) produceRuntimeCombos(runtime, profession.catalog, event);

      return;
    }

    // Keep the combo controller's selected binding on the packet that gameplay history records after resolution.
    event = host.combo.bind(event);

    // A grant precedes its synchronous buff reactions in gameplay; record that order before nested delivery runs.
    if (event.type === 'buff') runtime.observations.record(event);

    handlers.dispatch(event, runtime);

    // Shared relic descriptors react to actual events and queue their effects on this clock.
    if (event.type === 'action') execution.action?.(runtime, event);

    if (event.type === 'combat_start') runtime.relic.setCombatMarker(event);

    if (event.type === 'condition') execution.condition?.(runtime, event);

    // Proc rows keep recharge reductions for timeline badges and timed procs keep their deadline.
    if (event.type === 'proc')
      runtime.procRecorder?.record(
        {
          type: event.procType ?? 'skill',
          name: event.name ?? '',
          at: event.at,
          sourceSkill: event.sourceSkill,
          detail: event.detail,
          icon: event.icon,
          cooldownReduction: event.cooldownReduction,
          expiresAt: Number(event.duration) > 0 ? gw2Time(event.at + Number(event.duration)) : null
        },
        runtime.deathTime
      );

    if (event.type === 'weapon_set' || event.type === 'sigil_swap') host.weaponSwap?.(event);

    const eventType = event.type;

    if (
      eventType === 'action' ||
      eventType === 'weapon_set' ||
      eventType === 'boon_extension' ||
      eventType === 'marker'
    )
      runtime.observations.record(event);

    if (!preparedCombos.has(event)) produceRuntimeCombos(runtime, profession.catalog, event);

    if (eventType !== 'condition_buffer' && eventType !== 'condition_tick' && eventType !== 'action_update')
      recordExecuted(event);

    if (
      runtime.deathTime == null &&
      (runtime.encounter ? runtime.encounter.deathTime !== null : targetHealthReached(config, runtime, 0))
    ) {
      runtime.deathTime = event.at;
      lethalActivation = event.activationId;
    }
  }

  return {
    submitEffect,
    announceEffect,
    validateUnobservedAnnouncement,
    publishAnnouncement,
    dispatchEvent,
    executed,
    owner: (event: Gw2ResolverEvent) => packetDelivery.get(event)?.owner,
    /** Both equipment and profession reactions stop granting hostile rewards after the lethal packet. */
    react<Args extends Gw2ResolverDispatchArgs>(
      registry: Gw2ResolverReactionRegistry,
      ...args: Args
    ): Gw2ResolverReactionResult<Args[0]> {
      const event = args[2];

      if (runtime.deathTime != null && (isHostileTargetEvent(event) || event.comboId != null)) return;

      return withCause(event, () => registry.dispatch(...args));
    }
  };
}
