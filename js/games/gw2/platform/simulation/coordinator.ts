import { gw2Event, gw2Time } from '#gw2/platform/combat/clock.js';
import { ACTOR } from '#gw2/platform/constants.js';
import type { MutablePacket } from '#gw2/platform/events/events.js';
import type { PacketIdentity } from '#gw2/platform/events/identity.js';
import type { Gw2ResolverEvent } from '#gw2/platform/events/resolver-event.js';
import type { RuntimeDriverContext } from '#gw2/platform/execution/driver-contract.js';
import { GW2_RESOLVER_PHASE, gw2ResolverPhase } from '#gw2/platform/resolver/event-phase.js';
import type { Gw2EventQueue } from '#gw2/platform/resolver/types.js';
import type { RuntimeExecution } from '#gw2/platform/simulation/run-contract.js';
import type { Gw2Runtime } from '#gw2/platform/simulation/runtime-state.js';
import {
  FLIP_EXPIRY_PRIORITY,
  isRuntimeWork,
  type RuntimeQueueEntry,
  type RuntimeWork
} from '#gw2/platform/simulation/work-contract.js';
import { StableEventQueue } from '#kernel/events/queue.js';
import { DEFAULT_EXECUTION_ITERATION_LIMIT } from '#kernel/execution/limits.js';
import type { ObservationPolicy } from '#kernel/execution/observation.js';
import { observationEndTime } from '#kernel/execution/observation.js';
import type { WorkOwner } from '#kernel/execution/scheduling.js';

/** Condition pulses are scheduled for every active stack at once, so they carry no causal identity. */
function isSharedPulseType(type: string): boolean {
  return type === 'condition_tick' || type === 'condition_buffer';
}

/** The coordinator is the sole clock authority and retains causal scope on the same stable event heap. */
export function createExecutionCoordinator<T extends object>(getRuntime: () => Gw2Runtime<T>) {
  const queue = new StableEventQueue<RuntimeQueueEntry>({ phaseFor: gw2ResolverPhase });
  // Resolution submits packets without acquiring access to internal work or the coordinator's dispatch frontier.
  const packets: Gw2EventQueue = {
    enqueue(event) {
      if (event.kind === 'internal') throw new TypeError('Internal work must use the work factory.');

      // Gameplay cannot tie cleanup, which must run after every queued consequence at this timestamp.
      if (Number(event.priority) === FLIP_EXPIRY_PRIORITY)
        throw new RangeError('Priority is reserved for flip expiry.');

      let packet = gw2Event(identify(event));

      // Immediate buff reactions keep their grant ahead of tied strikes, including further buff reactions.
      if (
        !causeIsScheduled &&
        currentCause?.type === 'buff' &&
        packet.type === 'buff' &&
        packet.at === currentCause.at &&
        Number(currentCause.priority ?? 0) < Number(packet.priority ?? 0)
      )
        packet = { ...packet, priority: currentCause.priority };

      queue.enqueue(packet);
      return packet;
    },
    cancel: (event) => queue.cancel(event),
    get currentCausalOrder() {
      return queue.currentCausalOrder;
    },
    set currentCausalOrder(order) {
      queue.currentCausalOrder = order;
    },
    get currentTime() {
      return queue.currentTime;
    },
    get currentPhase() {
      return queue.currentPhase;
    }
  };
  let eventOrder = 0;
  // The event whose handlers or reactions are running; packets created meanwhile are its reactions.
  let currentCause: Gw2ResolverEvent | null = null;
  // Set while scheduled work runs: summon attack loops reschedule themselves and must not inherit the first cause.
  let causeIsScheduled = false;
  // Records the accepted cast's action as the cause of work performed outside event handling.
  const castActions = new Map<string, Gw2ResolverEvent>();
  // The cause active when each piece of internal work was scheduled.
  const workCauses = new WeakMap<object, Gw2ResolverEvent>();

  /**
   * Names the event that caused a packet created while another event is being handled. Shared condition pulses have
   * no single cause; a packet of another cast (a trap released at Combat Start, mines detonated by a different hit) or
   * of the cast being handled already has its owner; and follow-up packets of the same skill are its own impacts
   * rather than reactions. None of those record a parent.
   */
  function reactionParent(event: PacketIdentity): number | undefined {
    const cause = currentCause;
    const causeOrder = cause?.eventOrder;

    if (!cause || causeOrder == null || isSharedPulseType(event.type)) return undefined;

    // Summons own their scheduled attack loops; only direct reactions (a pet hit's bleed) record a cause.
    if (causeIsScheduled && event.actorType === ACTOR.SUMMON) return undefined;

    const activationId = typeof event.activationId === 'string' ? event.activationId : undefined;

    if (activationId != null && activationId !== cause.activationId && castActions.has(activationId)) return undefined;

    if (cause.type === 'action') return activationId === cause.activationId ? undefined : causeOrder;

    // Only a shared activation makes a same-skill packet a continuation; unattributed procs remain reactions.
    const continuesCause =
      activationId != null &&
      activationId === cause.activationId &&
      event.actorType === cause.actorType &&
      (event.skillId ?? event.sourceId) === (cause.skillId ?? cause.sourceId);
    return continuesCause ? undefined : causeOrder;
  }

  /**
   * Gives engine-owned pulse output an identity and parent consistent with service-submitted effects.
   */
  function identify<E extends PacketIdentity>(event: E): E {
    if (event.eventOrder != null || isSharedPulseType(event.type)) return event;

    return allocateIdentity(event);
  }

  // Fresh emissions reserve a new identity even when derived from an already identified packet.
  function allocateIdentity<E extends PacketIdentity>(event: E): E {
    const order = ++eventOrder;
    const parent = event.parentEventOrder ?? reactionParent(event);
    const causalOrder = event.causalOrder ?? queue.currentCausalOrder ?? order;
    return parent == null
      ? { ...event, eventOrder: order, causalOrder }
      : { ...event, eventOrder: order, causalOrder, parentEventOrder: parent };
  }

  /** Assign identity directly onto an already-detached packet to avoid copying every emitted event twice. */
  function assignIdentity<E extends PacketIdentity>(event: E): E {
    const order = ++eventOrder;
    const parent = event.parentEventOrder ?? reactionParent(event);
    const mutable: MutablePacket<PacketIdentity> = event;
    mutable.eventOrder = order;
    mutable.causalOrder = event.causalOrder ?? queue.currentCausalOrder ?? order;

    if (parent != null) mutable.parentEventOrder = parent;

    return event;
  }

  /** Runs an event's handlers, reactions, or scheduled work with it as the cause of anything they create. */
  function withCause<R>(cause: Gw2ResolverEvent | null, run: () => R, scheduled = false): R {
    const previous = currentCause;
    const previousScheduled = causeIsScheduled;
    currentCause = cause;
    causeIsScheduled = scheduled;
    try {
      return run();
    } finally {
      currentCause = previous;
      causeIsScheduled = previousScheduled;
    }
  }

  /** Internal work shares queue ordering without acquiring public packet identity. */
  function enqueueWork(work: RuntimeWork, independent = false): void {
    if (work.at < getRuntime().time) throw new RangeError('Internal work cannot backdate the live clock.');

    if (work.priority === FLIP_EXPIRY_PRIORITY && work.type !== 'runtime.flip-expiry')
      throw new RangeError('Priority is reserved for flip expiry.');

    const previousOrder = queue.currentCausalOrder;

    // Shared clocks have neither a scheduling parent nor inherited ordering from their starter or prior tick.
    if (independent) queue.currentCausalOrder = null;

    try {
      const queued = queue.enqueue(work);

      // Delayed work acts for whatever scheduled it, so its unattributed effects stay that event's reactions.
      if (!independent && currentCause) workCauses.set(queued, currentCause);
    } finally {
      queue.currentCausalOrder = previousOrder;
    }
  }

  /** Exact lifetime generations retire queued work and settle cancelled packet yields as rejected. */
  function cancelOwner(
    owner: WorkOwner,
    packetOwner: (packet: Gw2ResolverEvent) => WorkOwner | undefined,
    rejectPacket: (packet: Gw2ResolverEvent) => void
  ): void {
    queue.cancelWhere((event) => {
      const candidate = isRuntimeWork(event) ? event.owner : packetOwner(event);
      const matches = candidate?.id === owner.id && candidate.generation === owner.generation;

      if (matches && !isRuntimeWork(event)) rejectPacket(event);

      return matches;
    });
  }

  /** Project pending deadlines with their actual cause, excluding already identified physical summon loops. */
  function pendingEffects(
    executed: readonly Gw2ResolverEvent[],
    backgroundTasks: readonly string[] = []
  ): { at: number; cause: Gw2ResolverEvent }[] {
    const summonOwners = new Set(executed.flatMap((event) => (event.summonOwner == null ? [] : [event.summonOwner])));
    return queue.pending().flatMap((event) => {
      if (!isRuntimeWork(event)) {
        if (event.actorType === ACTOR.SUMMON || event.summonOwner != null || isSharedPulseType(event.type)) return [];

        return [{ at: event.at, cause: event }];
      }

      const work = event;

      if (
        work.type === 'runtime.flip-expiry' ||
        (work.owner && summonOwners.has(work.owner.id)) ||
        (work.type === 'runtime.task' && backgroundTasks.includes(work.payload.name))
      )
        return [];

      const cause = work.type === 'runtime.cast-task' ? castActions.get(work.payload.cast.id) : workCauses.get(event);
      return cause ? [{ at: event.at, cause }] : [];
    });
  }

  function run(
    runtime: Gw2Runtime<T>,
    execution: RuntimeExecution<T>,
    policy: ObservationPolicy,
    driverContext: RuntimeDriverContext<T>,
    dispatch: (event: RuntimeQueueEntry) => void,
    flushEffects: () => void,
    completion?: () => number,
    capturePlayerState?: () => void
  ): void {
    const cursor = execution.driver.cursor;
    const dispatchNext = (): void => {
      try {
        dispatch(queue.dequeue()!);
      } finally {
        queue.currentCausalOrder = null;
      }
    };

    // Each iteration either dispatches work, consumes one command, or advances to an actual boundary.
    let finished = false;
    for (let iteration = 0; iteration < DEFAULT_EXECUTION_ITERATION_LIMIT; iteration++) {
      // The next authored marker fixes a boundary, not a gameplay transition: opening packets at that instant remain eligible.
      if (cursor.command?.type === 'combat-start')
        runtime.engagementController.discoverBoundary(cursor.requestAt(runtime.time));

      const due = queue.peek();

      // Only a strike can admit an early grant. Completions and other earlier work retain their queue position.
      if (
        cursor.command?.type === 'cast' &&
        cursor.command.concurrentOffsetMs != null &&
        due?.at === runtime.time &&
        due.type === 'damage' &&
        queue.nextPhase === GW2_RESOLVER_PHASE.Ordinary &&
        execution.driver.advanceBuff(driverContext)
      )
        continue;

      // Gameplay at this timestamp runs before commands; expiry cleanup waits for same-time commands.
      if (due && due.at <= runtime.time && queue.nextPhase! < GW2_RESOLVER_PHASE.Expiry) {
        dispatchNext();
        continue;
      }

      // Once cleanup starts, drain every tied entry and its consequences before retrying commands.
      if (
        due &&
        due.at <= runtime.time &&
        queue.currentTime === runtime.time &&
        queue.currentPhase === GW2_RESOLVER_PHASE.Expiry
      ) {
        dispatchNext();
        continue;
      }

      const commandBoundary = execution.driver.advance(driverContext);

      if (commandBoundary === 'handled') continue;

      // Cleanup can unlock a blocked command, so it runs before a readiness rejection becomes final.
      if (due && due.at <= runtime.time) {
        dispatchNext();
        continue;
      }

      if (typeof commandBoundary === 'object') {
        driverContext.reject(commandBoundary.rejection);
        continue;
      }

      let nextCommandAt = commandBoundary;

      if (!cursor.command && runtime.rotationEndTime == null) {
        nextCommandAt = Math.max(cursor.endTime(), runtime.inputReadyAt);

        if (nextCommandAt <= runtime.time) {
          runtime.rotationEndTime = runtime.time;
          // A fixed safety horizon keeps condition scheduling live while an occurrence finishes early below.
          runtime.horizon = gw2Time(completion ? runtime.time + 120 : observationEndTime(policy, runtime.time));
          nextCommandAt = Infinity;
        } else {
          // All outputs visit the same player boundary, even if only the companion has work left.
          const playerEnd = Math.max(cursor.playerEndTime(), runtime.inputReadyAt);

          if (playerEnd > runtime.time) nextCommandAt = playerEnd;
          else if (capturePlayerState) {
            capturePlayerState();
            capturePlayerState = undefined;
          }
        }
      }

      const completionAt = completion && runtime.rotationEndTime != null ? completion() : Infinity;

      if (runtime.rotationEndTime != null && runtime.time >= completionAt) {
        runtime.horizon = runtime.time;
        finished = true;
        break;
      }

      if (runtime.horizon != null && runtime.time >= runtime.horizon) {
        if (runtime.rotationEndTime == null)
          throw new RangeError('Absolute observation endTimeMs cannot precede rotation end.');

        finished = true;
        break;
      }

      const next = Math.min(nextCommandAt, queue.peek()?.at ?? Infinity, runtime.horizon ?? Infinity, completionAt);

      if (!Number.isFinite(next) || next <= runtime.time) throw new Error('Live runtime has no advancing boundary.');

      // Observe the settled timestamp before the clock and time-dependent resources move forward.
      flushEffects();
      runtime.time = gw2Time(next);
      runtime.resourceController.advance();
      runtime.endurance.advance();
      runtime.cooldownController.refresh(runtime.time);
    }

    if (!finished || runtime.rotationEndTime == null) throw new Error('Live runtime exceeded its action safety limit.');

    // The final timestamp has no following clock advance to flush its accepted state.
    flushEffects();
  }

  return {
    queue,
    packets,
    identify,
    allocateIdentity,
    assignIdentity,
    reactionParent,
    withCause,
    currentCause: () => currentCause,
    enqueueWork,
    cancelOwner,
    pendingEffects,
    run,
    eventOrder: () => eventOrder,
    recordAction: (id: string, event: Gw2ResolverEvent) => castActions.set(id, event),
    castAction: (id: string) => castActions.get(id),
    workCause: (work: RuntimeWork) => workCauses.get(work)
  };
}
