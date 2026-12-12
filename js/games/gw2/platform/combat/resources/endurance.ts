import { gw2CooldownReadyAt } from '#gw2/platform/combat/action-tick.js';
import { boonIntervalsFromWindows, prepareBoonWindows, type BoonWindow } from '#gw2/platform/combat/boons.js';
import { GW2_TICK_MS } from '#gw2/platform/combat/clock.js';
import { BOON, RECIPIENT } from '#gw2/platform/constants.js';
import type { SimulationEvent } from '#gw2/platform/events/events.js';
import type { Gw2Config } from '#gw2/platform/simulation/config.js';
import { timeKey } from '#kernel/core/clock.js';
import type { RateInterval } from '#kernel/core/rate-intervals.js';
import type { ResourceClock } from '#kernel/resources/accrual.js';
import { cappedResource, grantCapped, resourceAtLeast } from '#kernel/resources/pool.js';

/** Cache one runtime's append-only executed history; unrelated facts cannot change its prepared self-Vigor windows. */
export function createVigorWindowReader(events: readonly SimulationEvent[]): () => readonly BoonWindow[] {
  const kind = BOON.VIGOR;
  const relevant: SimulationEvent[] = [];
  let cursor = 0;
  let windows: readonly BoonWindow[] | undefined;
  return () => {
    let dirty = false;
    // Consume execution order, including new facts at the same timestamp as an earlier readiness query.
    while (cursor < events.length) {
      const event = events[cursor++];

      if (
        !event.cancelled &&
        ((event.type === 'buff' && String(event.kind).toLowerCase() === kind) ||
          (event.type === 'boon_extension' && (!event.kind || event.kind === kind) && event.excludedKind !== kind))
      ) {
        relevant.push(event);
        dirty = true;
      }
    }

    if (!windows || dirty) windows = prepareBoonWindows(relevant, kind, RECIPIENT.SELF, undefined, true);

    return windows;
  };
}

/**
 * Rates are constant across each segment, so sample its interior: a bonus whose deadline is the segment start still
 * counts at that instant, but contributes no regeneration to the segment that follows it.
 */
function segmentSample(from: number, to: number): number {
  return Number.isFinite(to) ? from + Math.floor(timeKey(to - from) / 2) / 1_000_000 : from + 1;
}

/** Shares self-Vigor history for recovery and readiness while professions retain their rate policy. */
export function* vigorEnduranceIntervals(
  context: {
    readonly vigorWindows: () => readonly BoonWindow[];
    readonly config: Pick<Gw2Config, 'boons'>;
  },
  start: number,
  end: number,
  rateAt: (vigor: boolean, at: number) => number,
  rateBoundaries: readonly number[] = []
): Generator<RateInterval> {
  // Endurance uses executed self-Vigor history; empty windows and permanent Vigor need no history reconstruction.
  if (end <= start) return;

  const intervals = context.config.boons?.vigor
    ? [{ start, end, active: true }]
    : boonIntervalsFromWindows(context.vigorWindows(), start, end);
  // Timed profession bonuses split the same windows used by both recovery and affordability forecasts.
  let boundaries: number[] | undefined;

  if (rateBoundaries.length) {
    for (let index = 0; index < rateBoundaries.length; index += 1) {
      const boundary = rateBoundaries[index]!;

      if (boundary > start && boundary < end) {
        boundaries ??= [];
        boundaries.push(boundary);
      }
    }

    if (boundaries && boundaries.length > 1) boundaries = [...new Set(boundaries)].sort((a, b) => a - b);
  }

  let index = 0;
  for (const interval of intervals) {
    let from = interval.start;

    if (boundaries) {
      while (index < boundaries.length && boundaries[index]! < interval.end) {
        const boundary = boundaries[index++]!;

        if (boundary <= from) continue;

        yield { start: from, end: boundary, rate: rateAt(interval.active, segmentSample(from, boundary)) };
        from = boundary;
      }
    }

    yield { start: from, end: interval.end, rate: rateAt(interval.active, segmentSample(from, interval.end)) };
  }
}

/** Advances capped endurance without allowing an older scheduler timestamp to regenerate or rewind state. */
export function advanceEndurance(
  state: Readonly<ResourceClock>,
  at: number,
  regenerationPerSecond: number
): ResourceClock {
  if (at <= state.updatedAt) {
    return { ...state };
  }

  // A zero rate must remain idle even when an observation window has no finite endpoint.
  const unitsPerSecond = Math.max(0, regenerationPerSecond);
  return {
    ...state,
    value: cappedResource(
      state.value + (unitsPerSecond === 0 ? 0 : (at - state.updatedAt) * unitsPerSecond),
      state.maximum
    ),
    updatedAt: at,
    unitsPerSecond
  };
}

/** Pays a non-negative endurance cost and anchors subsequent regeneration at the spend timestamp. */
export function spendEndurance(state: Readonly<ResourceClock>, amount: number, at: number): ResourceClock {
  return {
    ...state,
    value: cappedResource(state.value - Math.max(0, amount), state.maximum),
    updatedAt: Math.max(state.updatedAt, at)
  };
}

/** Adds a non-negative endurance grant up to the supplied cap and anchors regeneration at the grant timestamp. */
export function grantEndurance(state: Readonly<ResourceClock>, amount: number, at: number): ResourceClock {
  return {
    ...state,
    value: grantCapped(state.value, amount, state.maximum),
    updatedAt: Math.max(state.updatedAt, at)
  };
}

/** Finds the fractional threshold before applying tick detection, so boon boundaries cannot change earned progress. */
function enduranceThresholdAt(
  currentEndurance: number,
  cost: number,
  at: number,
  regenerationPerSecond: number
): number | null {
  const missing = Math.max(0, Math.max(0, cost) - currentEndurance);

  // Only resource arithmetic drift is tolerated; timestamp precision must not discount the cost.
  if (resourceAtLeast(currentEndurance, Math.max(0, cost))) return at;

  return regenerationPerSecond > 0 ? at + missing / regenerationPerSecond : null;
}

/** Settle only through the observation time, retaining its active policy rate without replaying history or accruing gaps. */
export function advanceEnduranceIntervals(
  state: Readonly<ResourceClock>,
  intervals: Iterable<RateInterval>,
  at = Infinity
): ResourceClock {
  const current = { ...state };
  for (const interval of intervals) {
    if (interval.start > at) break;

    const start = Math.max(current.updatedAt, interval.start);
    const end = Math.min(interval.end, at);

    if (end > start) {
      // Mutate the freshly copied accumulator in place instead of cloning once per interval.
      const unitsPerSecond = Math.max(0, interval.rate);
      current.value = cappedResource(
        current.value + (unitsPerSecond === 0 ? 0 : (end - start) * unitsPerSecond),
        current.maximum
      );
      current.updatedAt = end;
      current.unitsPerSecond = unitsPerSecond;
    }

    if (interval.end > at) {
      current.unitsPerSecond = Math.max(0, interval.rate);
      break;
    }
  }

  return current;
}

/** Predicts affordability using advancement's capped, nonnegative recovery and stops at the first funded window. */
export function enduranceIntervalsReadyAt(
  state: Readonly<ResourceClock>,
  cost: number,
  intervals: Iterable<RateInterval>
): number | null {
  if (!resourceAtLeast(Math.max(0, state.maximum), cost)) return null;

  let current = {
    ...state,
    value: cappedResource(state.value, state.maximum),
    updatedAt: state.updatedAt
  };
  for (const interval of intervals) {
    const start = Math.max(current.updatedAt, interval.start);

    if (interval.end <= start) continue;

    const readyAt = enduranceThresholdAt(current.value, cost, start, interval.rate);

    if (readyAt != null && Number.isFinite(readyAt) && readyAt <= interval.end) {
      if (resourceAtLeast(current.value, cost) && start === state.updatedAt) return start;

      const tickAt = gw2CooldownReadyAt(readyAt);
      // Clock rounding cannot turn a real shortage into present affordability, even below microsecond precision.
      return tickAt <= start && !resourceAtLeast(current.value, cost)
        ? gw2CooldownReadyAt(start + GW2_TICK_MS / 1000)
        : tickAt;
    }

    if (interval.end === Infinity) return null;

    current = advanceEndurance({ ...current, updatedAt: start }, interval.end, interval.rate);
  }

  return null;
}
