/**
 * Stable event queue helpers used by both scheduling and resolution. Events are
 * ordered by timestamp, phase, priority, causal placement (untagged last), then stable
 * insertion order. Missing or nonfinite causal metadata shares the untagged tier.
 */
import { canonicalTime, timeKey } from '#kernel/core/clock.js';
import { DEFAULT_EXECUTION_ITERATION_LIMIT } from '#kernel/execution/limits.js';

export interface QueuedEvent {
  readonly at: number;
  readonly priority?: number;
  readonly causalOrder?: number;
  readonly eventOrder?: number;
  readonly [field: string]: unknown;
}

/** Require a finite at timestamp; normalize without mutating inputs or copying already canonical events. */
export function canonicalEvent<T extends QueuedEvent>(event: T): T {
  let at: number;
  try {
    at = canonicalTime(event.at);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;

    // Attribute invalid clock inputs to their producer without changing the clock's validation rules.
    throw new RangeError(
      `${error.message} Event ${String(event.type ?? 'event')} from ${String(event.sourceId ?? event.name ?? 'unknown source')}.`,
      { cause: error }
    );
  }

  return event.at === at ? event : { ...event, at };
}

/** Returns finite ordering metadata, preferring explicit causal placement over emission order. */
export function eventCausalOrder(event: Pick<QueuedEvent, 'causalOrder' | 'eventOrder'>): number | null {
  const order = Number(event.causalOrder ?? event.eventOrder);
  return Number.isFinite(order) ? order : null;
}

interface HeapEntry<T extends QueuedEvent> {
  readonly event: T;
  /** Canonical event timestamp retained beside microsecond key to verify integrity without float division. */
  readonly at: number;
  /** Integer microseconds preserve exact queue ordering while public event timestamps remain seconds. */
  readonly timeKeyMicroseconds: number;
  readonly phase: number;
  readonly causalOrder: number | null;
  /** Numeric sort key maps untagged entries to Infinity once at insertion so comparisons stay monomorphic. */
  readonly causalOrderSortKey: number;
  readonly sequence: number;
  readonly priority: number;
  readonly explicitCausalOrder: number | null;
  cancelled: boolean;
}

function compareHeapEntries<T extends QueuedEvent>(left: HeapEntry<T>, right: HeapEntry<T>): number {
  return (
    left.timeKeyMicroseconds - right.timeKeyMicroseconds ||
    left.phase - right.phase ||
    left.priority - right.priority ||
    left.causalOrderSortKey - right.causalOrderSortKey ||
    left.sequence - right.sequence
  );
}

/**
 * Stable min-heap for resolver event queues. Equal events retain insertion
 * order independently of any causal metadata already present on the event.
 * Resolver-created events inherit the causal order of the event currently
 * being handled, keeping derived effects adjacent to their cause without
 * leaking ordering state between simulations.
 */
export class StableEventQueue<T extends QueuedEvent = QueuedEvent> {
  private readonly heap: HeapEntry<T>[] = [];
  private nextSequence = 0;
  currentCausalOrder: number | null = null;
  private current: { at: number; phase: number } | null = null;
  private sameTimeCount = 0;
  private readonly phaseFor?: (event: T, current: Readonly<{ at: number; phase: number }> | null) => number;

  /** Start empty with the shared execution limit so commands and packets cannot bypass the same-time budget. */
  constructor(
    options: {
      phaseFor?: (event: T, current: Readonly<{ at: number; phase: number }> | null) => number;
    } = {}
  ) {
    this.phaseFor = options.phaseFor;
  }

  get currentPhase(): number {
    return this.current?.phase ?? 0;
  }
  get currentTime(): number | null {
    return this.current?.at ?? null;
  }

  /** Inspect the next event's assigned phase without recomputing inherited ordering. */
  get nextPhase(): number | undefined {
    this.peek();
    return this.heap[0]?.phase;
  }

  /** Observe live deadlines without consuming work or exposing cancelled insertions. */
  pending(): readonly T[] {
    return this.heap.filter((entry) => !entry.cancelled).map((entry) => entry.event);
  }

  /** Game-owned phases stay private to heap entries; derived work cannot rewind an already handled instant. */
  private entry(input: T, sequence: number): HeapEntry<T> {
    const event = canonicalEvent(input);
    const at = event.at;
    const phase = this.phaseFor?.(event, this.current) ?? 0;

    if (!Number.isFinite(phase)) throw new RangeError('Event phase must be finite.');

    const priority = Number(event.priority ?? 0);

    if (!Number.isFinite(priority)) throw new RangeError('Event priority must be finite.');

    if (this.current && (at < this.current.at || (at === this.current.at && phase < this.current.phase))) {
      throw new RangeError(
        `Cannot enqueue past time or phase at ${at}s from ${String(event.sourceId ?? event.type ?? 'event')}.`
      );
    }

    const explicitCausalOrder = eventCausalOrder(event);
    const causalOrder = explicitCausalOrder ?? this.currentCausalOrder;
    return {
      event,
      at,
      timeKeyMicroseconds: timeKey(at),
      phase,
      causalOrder,
      causalOrderSortKey: causalOrder ?? Infinity,
      explicitCausalOrder,
      priority,
      sequence,
      cancelled: false
    };
  }

  enqueue(event: T): T {
    const entry = this.entry(event, this.nextSequence);
    this.nextSequence += 1;
    const heap = this.heap;
    let index = heap.push(entry) - 1;
    // Hole-sift up avoids repeated swap tuple allocations and writes the inserted entry once.
    while (index > 0) {
      const parent = (index - 1) >>> 1;
      const parentEntry = heap[parent]!;

      if (compareHeapEntries(entry, parentEntry) >= 0) break;

      heap[index] = parentEntry;
      index = parent;
    }

    heap[index] = entry;
    return entry.event;
  }

  /** Inspect live work without advancing the frontier, including at an inclusive observation endpoint. */
  peek(): T | undefined {
    this.discardCancelledHead();
    const first = this.heap[0];

    if (!first) return undefined;

    // Keys are captured in the heap; reject edits instead of silently dispatching a corrupted packet.
    if (
      first.event.at !== first.at ||
      Number(first.event.priority ?? 0) !== first.priority ||
      eventCausalOrder(first.event) !== first.explicitCausalOrder
    ) {
      throw new Error('Queued event ordering keys changed; cancel and enqueue a replacement.');
    }

    return first.event;
  }

  /** Cancel current insertions only; later work, including a renewed lifetime, remains eligible. */
  cancel(event: T): void {
    this.cancelWhere((pending) => pending === event);
  }

  /** Lifetime owners choose cancellable work explicitly, independently of activation attribution. */
  cancelWhere(matches: (event: T) => boolean): void {
    // Linear cancellation scan; add an identity index only if measured cancellation cost warrants it.
    for (const entry of this.heap) if (!entry.cancelled && matches(entry.event)) entry.cancelled = true;
  }

  /**
   * Commands share the frontier and safety budget. A supplied priority inserts a transaction before lower-priority
   * work in the same phase; the default requires that phase to drain. Neither form can bypass an earlier timestamp.
   */
  advanceFrontier(at: number, phase = 0, source = 'command', priority = Infinity): void {
    at = canonicalTime(at);

    if (!Number.isFinite(priority) && priority !== Infinity)
      throw new RangeError('Command priority must be finite or the draining boundary.');

    this.peek();

    const first = this.heap[0];
    const key = timeKey(at);

    if (
      first &&
      (first.timeKeyMicroseconds < key ||
        (first.timeKeyMicroseconds === key &&
          (first.phase < phase || (first.phase === phase && first.priority <= priority))))
    ) {
      throw new RangeError(`Cannot advance past pending work at ${at}s from ${source}.`);
    }

    this.moveFrontier(at, phase, source);
  }

  private moveFrontier(at: number, phase: number, source: string): void {
    if (!Number.isFinite(phase)) throw new RangeError('Event phase must be finite.');

    if (this.current && (at < this.current.at || (at === this.current.at && phase < this.current.phase))) {
      throw new RangeError(`Cannot advance to past time or phase at ${at}s from ${source}.`);
    }

    this.sameTimeCount = this.current?.at === at ? this.sameTimeCount + 1 : 1;

    // Reuse the private frontier record because only phaseFor reads it synchronously during enqueue.
    if (this.current) {
      this.current.at = at;
      this.current.phase = phase;
    } else {
      this.current = { at, phase };
    }

    this.currentCausalOrder = null;

    if (this.sameTimeCount > DEFAULT_EXECUTION_ITERATION_LIMIT) {
      throw new Error(
        `Same-time event safety limit (${DEFAULT_EXECUTION_ITERATION_LIMIT}) exceeded at ${at}s from ${source}.`
      );
    }
  }

  dequeue(): T | undefined {
    if (!this.peek()) return undefined;

    const first = this.removeHead()!;
    this.moveFrontier(first.at, first.phase, String(first.event.sourceId ?? first.event.type ?? 'event'));
    this.currentCausalOrder = first.causalOrder;
    return first.event;
  }

  private discardCancelledHead(): void {
    while (this.heap[0]?.cancelled) this.removeHead();
  }

  private removeHead(): HeapEntry<T> | undefined {
    const heap = this.heap;
    const first = heap[0];
    const last = heap.pop();

    if (heap.length > 0 && last) {
      // Hole-sift down places the replacement leaf once without allocating swap tuples.
      let index = 0;
      const length = heap.length;
      while (true) {
        const left = index * 2 + 1;

        if (left >= length) break;

        const right = left + 1;
        let smallest = left;

        if (right < length && compareHeapEntries(heap[right]!, heap[left]!) < 0) smallest = right;

        if (compareHeapEntries(last, heap[smallest]!) <= 0) break;

        heap[index] = heap[smallest]!;
        index = smallest;
      }

      heap[index] = last;
    }

    return first;
  }
}
