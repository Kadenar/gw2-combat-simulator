import { buffApplicationExpiry } from '#gw2/platform/combat/buff-expiry.js';
import { effectStateIntervalValue, type EffectState } from '#gw2/platform/combat/effect-state.js';
import type { EffectMetadata, SimulationEvent, SimulationEventBase } from '#gw2/platform/events/events.js';
import { canonicalTime } from '#kernel/core/clock.js';
import { cloneData } from '#kernel/core/clone.js';

/** Charts retain stable source identity and label inputs without carrying full combat payloads into every segment. */
export interface EffectSource extends Pick<
  SimulationEventBase,
  'type' | 'kind' | 'at' | 'eventOrder' | 'source' | 'skillName' | 'name'
> {
  /** Detached annotations preserve family-owned presentation inputs. */
  readonly metadata?: EffectMetadata;
}

export interface EffectSegment {
  readonly source?: EffectSource;
  readonly start: number;
  readonly end: number;
  readonly count: number;
  readonly countLimit: number | null;
  readonly expiresAt: number | null;
}

export interface EffectTrack extends Omit<EffectState<EffectSource>, 'windows'> {
  readonly id: string;
  readonly segments: readonly EffectSegment[];
  readonly terminal: {
    readonly count: number;
    readonly expiresAt: number | null;
    readonly source?: EffectSource;
  };
}

export interface EffectReport {
  readonly start: number;
  readonly end: number;
  readonly tracks: readonly EffectTrack[];
}

/** Optional reporting observes accepted state through this protocol without exposing recorder storage. */
export interface EffectReportObserver {
  capture(at: number, states: readonly EffectState[], owner?: string): void;
  finish(end: number): EffectReport;
}

interface RecordedSegment {
  readonly source?: EffectSource;
  readonly start: number;
  end: number;
  readonly count: number;
  readonly countLimit: number | null;
  readonly expiresAt: number | null;
}

interface RecordedEffect {
  state: EffectState<EffectSource>;
  at: number;
  segments: RecordedSegment[];
  owner: string;
  capture: number;
}

/** Index identity components separately so repeated observations never rebuild and hash long composite IDs. */
function effectGroup<T>(groups: Map<string, Map<string, T>>, key: string): Map<string, T> {
  let group = groups.get(key);

  if (!group) {
    group = new Map();
    groups.set(key, group);
  }

  return group;
}

/** Commit observations at execution boundaries; expiry is derived from the same accepted windows as live state. */
export class EffectRecorder implements EffectReportObserver {
  private readonly tracks = new Map<string, RecordedEffect>();
  private readonly owners = new Map<string, Set<RecordedEffect>>();
  // Fast-path single-track scopes (nearly all buff/condition scopes) to avoid 4-level Map lookups per update.
  private readonly primaryTrackByOwner = new Map<string, RecordedEffect>();
  private readonly origins = new Map<string, Map<string, Map<string, Map<string, RecordedEffect>>>>();
  private readonly sources = new WeakMap<SimulationEvent, EffectSource>();
  private captureNumber = 0;

  /** Snapshot each source once per recorder; mutable action lifecycle and damage details are not chart label inputs. */
  private copySource(source: SimulationEvent | undefined): EffectSource | undefined {
    if (!source) return undefined;

    let copy = this.sources.get(source);

    if (!copy) {
      copy = Object.freeze({
        type: source.type,
        kind: source.kind,
        at: source.at,
        eventOrder: source.eventOrder,
        source: source.source,
        skillName: source.skillName,
        name: source.name,
        ...(source.metadata == null ? {} : { metadata: Object.freeze({ ...source.metadata }) })
      });
      this.sources.set(source, copy);
    }

    return copy;
  }

  /** Keep scalar windows detached while sharing their compact, immutable source records across captures. */
  private snapshotEffectState(state: EffectState): EffectState<EffectSource> {
    const sourceWindows = state.windows;
    const length = sourceWindows.length;
    const windows: Array<{
      readonly expiresAt: number | null;
      readonly removedAt?: number;
      readonly stacks: number;
      readonly source?: EffectSource;
    }> = new Array(length);

    for (let index = 0; index < length; index += 1) {
      const window = sourceWindows[index]!;
      const source = window.source === undefined ? undefined : this.copySource(window.source);
      windows[index] =
        window.removedAt === undefined
          ? source === undefined
            ? { expiresAt: window.expiresAt, stacks: window.stacks }
            : { expiresAt: window.expiresAt, stacks: window.stacks, source }
          : source === undefined
            ? { expiresAt: window.expiresAt, removedAt: window.removedAt, stacks: window.stacks }
            : { expiresAt: window.expiresAt, removedAt: window.removedAt, stacks: window.stacks, source };
    }

    return {
      ...state,
      source: state.source === undefined ? undefined : this.copySource(state.source),
      windows
    };
  }

  capture(at: number, states: readonly EffectState[], owner = 'runtime'): void {
    const capture = ++this.captureNumber;
    let owned = this.owners.get(owner);

    if (!owned) {
      owned = new Set();
      this.owners.set(owner, owned);
    }

    const primary = this.primaryTrackByOwner.get(owner);

    for (let stateIndex = 0; stateIndex < states.length; stateIndex += 1) {
      const state = states[stateIndex]!;
      let previous: RecordedEffect | undefined;
      let kinds: Map<string, RecordedEffect> | undefined;

      if (
        primary &&
        primary.state.kind === state.kind &&
        primary.state.origin === state.origin &&
        primary.state.recipient === state.recipient &&
        primary.state.category === state.category
      ) {
        previous = primary;
      } else {
        kinds = effectGroup(effectGroup(effectGroup(this.origins, state.origin), state.recipient), state.category);
        previous = kinds.get(state.kind);
      }

      if (previous && previous.owner !== owner)
        throw new TypeError(`Effect track already belongs to ${previous.owner}: ${state.kind}`);

      if (previous?.capture === capture)
        throw new TypeError(
          `Duplicate effect state owner: ${state.origin}:${state.recipient}:${state.category}:${state.kind}`
        );

      if (previous) previous.capture = capture;

      if (
        previous &&
        previous.state.countLimit === state.countLimit &&
        previous.state.durationLimit === state.durationLimit &&
        previous.state.measure === state.measure &&
        previous.state.name === state.name &&
        previous.state.source?.eventOrder === state.source?.eventOrder &&
        previous.state.source?.at === state.source?.at &&
        previous.state.windows.length === state.windows.length
      ) {
        const previousWindows = previous.state.windows;
        const nextWindows = state.windows;
        let equal = true;
        for (let index = 0; index < previousWindows.length; index += 1) {
          const prev = previousWindows[index]!;
          const next = nextWindows[index]!;

          if (
            prev.expiresAt !== next.expiresAt ||
            prev.removedAt !== next.removedAt ||
            prev.stacks !== next.stacks ||
            prev.source?.eventOrder !== next.source?.eventOrder ||
            prev.source?.at !== next.source?.at
          ) {
            equal = false;
            break;
          }
        }

        if (equal) continue;
      }

      if (previous) {
        this.advance(previous, at);
        previous.state = this.snapshotEffectState(state);
        previous.at = at;
        previous.owner = owner;
      } else {
        const track = { state: this.snapshotEffectState(state), at, segments: [], owner, capture };
        kinds!.set(state.kind, track);
        owned.add(track);

        if (owned.size === 1) this.primaryTrackByOwner.set(owner, track);

        this.tracks.set(`${state.origin}:${state.recipient}:${state.category}:${state.kind}`, track);
      }
    }

    // Fast path: when this scope's single track was just visited, nothing in `owned` can have been omitted.
    if (owned.size === 1 && primary && primary.capture === capture) return;

    // Complete snapshots clear only their own tracks; incremental callers never scan unrelated owners.
    for (const track of owned) {
      if (track.capture === capture || !track.state.windows.length) continue;

      this.advance(track, at);
      track.state = { ...track.state, windows: [] };
    }
  }

  /**
   * Records the track's value over one interval. A zero count adds nothing, and an interval that continues the last
   * segment with the same value extends that segment.
   */
  private appendInterval(track: RecordedEffect, start: number, finish: number): void {
    if (finish <= start) return;

    // Each segment is half-open, so its value is the state just after its start.
    const value = effectStateIntervalValue(track.state, start);

    if (!value.count) return;

    const previous = track.segments.at(-1);

    if (
      previous &&
      previous.end === start &&
      previous.count === value.count &&
      previous.countLimit === track.state.countLimit &&
      previous.expiresAt === value.expiresAt &&
      previous.source?.eventOrder === value.source?.eventOrder &&
      previous.source?.at === value.source?.at
    ) {
      // Segments remain private until finish(), so extend the contiguous tail in place.
      previous.end = finish;
    } else {
      track.segments.push({
        start,
        end: finish,
        count: value.count,
        expiresAt: value.expiresAt,
        countLimit: track.state.countLimit,
        source: value.source
      });
    }
  }

  private advance(track: RecordedEffect, end: number): void {
    if (end < track.at) throw new RangeError('Effect observations must follow execution time.');

    if (end === track.at) return;

    const windows = track.state.windows;

    if (!windows.length) {
      track.at = end;
      return;
    }

    // Fast path: most transitions have no window expiring strictly inside (track.at, end).
    let innerBoundaries: number[] | undefined;
    for (let index = 0; index < windows.length; index += 1) {
      // A removed window's segment ends at its removal, not its natural deadline.
      const expiry = buffApplicationExpiry(windows[index]!);

      if (expiry > track.at && expiry < end) {
        innerBoundaries ??= [];
        innerBoundaries.push(expiry);
      }
    }

    if (!innerBoundaries) {
      this.appendInterval(track, track.at, end);
      track.at = end;
      return;
    }

    if (innerBoundaries.length > 1) innerBoundaries.sort((a, b) => a - b);

    let start = track.at;
    for (let index = 0; index < innerBoundaries.length; index += 1) {
      const boundary = innerBoundaries[index]!;

      if (boundary === start) continue;

      this.appendInterval(track, start, boundary);
      start = boundary;
    }

    this.appendInterval(track, start, end);
    track.at = end;
  }

  finish(end: number): EffectReport {
    const tracks: EffectTrack[] = [];
    for (const [id, track] of this.tracks) {
      this.advance(track, end);
      const { windows: _windows, ...metadata } = track.state;
      const segments: EffectSegment[] = [];
      for (let index = 0; index < track.segments.length; index += 1) {
        const segment = track.segments[index]!;

        if (segment.start >= end) continue;

        segments.push({ ...segment, end: Math.min(end, segment.end) });
      }

      const terminal = effectStateIntervalValue(track.state, end);
      tracks.push({ ...metadata, id, segments, terminal });
    }

    // First visible intervals define chart order; stable IDs break timestamp ties independently of capture order.
    tracks.sort(
      (a, b) =>
        (a.segments[0]?.start ?? end) - (b.segments[0]?.start ?? end) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
    return cloneData({ start: 0, end, tracks });
  }
}

/** Reports expose accepted counts and deadlines; queries never enforce a chart-specific cap. */
export function effectStateAt(report: EffectReport, track: EffectTrack, at: number) {
  at = canonicalTime(at);

  if (at < report.start || at > report.end) return null;

  if (at === report.end) return { ...track.terminal };

  let low = 0,
    high = track.segments.length;
  while (low < high) {
    const middle = (low + high) >>> 1;

    if (track.segments[middle]!.end <= at) low = middle + 1;
    else high = middle;
  }

  const segment = track.segments[low];
  return segment && segment.start <= at
    ? { count: segment.count, expiresAt: segment.expiresAt, source: segment.source }
    : { count: 0, expiresAt: at, source: undefined };
}

/** Integrate exact segments so zoom and sample spacing never change uptime or average counts. */
export function effectSummary(track: EffectTrack, start: number, end: number) {
  let active = 0,
    counts = 0,
    maximum = 0;
  for (const segment of track.segments) {
    const elapsed = Math.max(0, Math.min(end, segment.end) - Math.max(start, segment.start));

    if (segment.count > 0) active += elapsed;

    counts += elapsed * segment.count;

    if (segment.countLimit != null && segment.count >= segment.countLimit) maximum += elapsed;
  }

  const duration = Math.max(0, end - start);
  return {
    uptime: duration > 0 ? active / duration : 0,
    averageStacks: duration > 0 ? counts / duration : 0,
    ...(track.countLimit == null || track.measure === 'remaining-duration'
      ? {}
      : { maximumStacks: track.countLimit, maximumStackUptime: duration > 0 ? maximum / duration : 0 })
  };
}
