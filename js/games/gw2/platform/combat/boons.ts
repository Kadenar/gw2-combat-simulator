import type { Gw2Stats } from '#gw2/platform/attributes/stats.js';
import { buffApplicationExpiry, buffWindowActive, buffWindowActiveAtKey } from '#gw2/platform/combat/buff-expiry.js';
import { gw2Event, gw2Time } from '#gw2/platform/combat/clock.js';
import { gw2EffectExpiresAt, roundEffectDuration } from '#gw2/platform/combat/effect-timing.js';
import { BOON, BOON_NAMES, RECIPIENT, type BoonId } from '#gw2/platform/constants.js';
import type { Gw2SigilSet } from '#gw2/platform/equipment/sigils/types.js';
import type { ResolvedEffectAudience, SimulationEvent } from '#gw2/platform/events/events.js';
import { canonicalTime, timeKey } from '#kernel/core/clock.js';
import { clamp } from '#kernel/core/numeric.js';
import { eventCausalOrder } from '#kernel/events/queue.js';

interface BuffAudienceMetadata {
  readonly resolvedAudience?: ResolvedEffectAudience;
}

interface DurationStackApplication {
  readonly extension?: boolean;
  readonly at: unknown;
  readonly duration?: unknown;
  readonly expiresAt?: unknown;
  readonly stacks?: unknown;
}

interface DurationStackOptions<T> {
  readonly includes?: (application: T) => boolean;
  readonly duration?: (application: T) => number;
  readonly maximum?: number;
  readonly ordered?: boolean;
}

const GW2_BOON_DURATION_CAP_SECONDS = 30;
const GW2_SWIFTNESS_DURATION_CAP_SECONDS = 60;

// The Technician pulses with 10-second boon grants.
// The simulation starts on a pulse because builds do not record the console's precombat phase.
export const TRAINING_CONSOLE = Object.freeze({ intervalSeconds: 10, boonDurationSeconds: 10 });

export const MAX_MIGHT_STACKS = 25;
// Standard metadata is shared by combat queries and effect reporting.
const STANDARD_BOON_DEFINITIONS: Readonly<Record<string, StandardBoonPresentation>> = Object.freeze({
  [BOON.AEGIS]: Object.freeze({ name: BOON_NAMES[BOON.AEGIS], maximumStacks: 1 }),
  [BOON.ALACRITY]: Object.freeze({ name: BOON_NAMES[BOON.ALACRITY], maximumDuration: GW2_BOON_DURATION_CAP_SECONDS }),
  [BOON.FURY]: Object.freeze({ name: BOON_NAMES[BOON.FURY], maximumDuration: GW2_BOON_DURATION_CAP_SECONDS }),
  [BOON.MIGHT]: Object.freeze({ name: BOON_NAMES[BOON.MIGHT], maximumStacks: MAX_MIGHT_STACKS }),
  [BOON.PROTECTION]: Object.freeze({
    name: BOON_NAMES[BOON.PROTECTION],
    maximumDuration: GW2_BOON_DURATION_CAP_SECONDS
  }),
  [BOON.QUICKNESS]: Object.freeze({ name: BOON_NAMES[BOON.QUICKNESS], maximumDuration: GW2_BOON_DURATION_CAP_SECONDS }),
  [BOON.REGENERATION]: Object.freeze({
    name: BOON_NAMES[BOON.REGENERATION],
    maximumDuration: GW2_BOON_DURATION_CAP_SECONDS
  }),
  [BOON.RESISTANCE]: Object.freeze({
    name: BOON_NAMES[BOON.RESISTANCE],
    maximumDuration: GW2_BOON_DURATION_CAP_SECONDS
  }),
  [BOON.RESOLUTION]: Object.freeze({
    name: BOON_NAMES[BOON.RESOLUTION],
    maximumDuration: GW2_BOON_DURATION_CAP_SECONDS
  }),
  [BOON.STABILITY]: Object.freeze({ name: BOON_NAMES[BOON.STABILITY] }),
  [BOON.SWIFTNESS]: Object.freeze({
    name: BOON_NAMES[BOON.SWIFTNESS],
    maximumDuration: GW2_SWIFTNESS_DURATION_CAP_SECONDS
  }),
  [BOON.VIGOR]: Object.freeze({ name: BOON_NAMES[BOON.VIGOR], maximumDuration: GW2_BOON_DURATION_CAP_SECONDS })
});

export const GW2_STANDARD_BOONS = Object.freeze(Object.values(BOON));
const STANDARD_BOON_SET = new Set(GW2_STANDARD_BOONS);
const DURATION_STACKING_BOON_CAPS = new Map(
  Object.entries(STANDARD_BOON_DEFINITIONS).flatMap(([kind, definition]) =>
    definition.maximumDuration == null ? [] : [[kind, definition.maximumDuration] as const]
  )
);

interface StandardBoonPresentation {
  readonly name: string;
  readonly maximumStacks?: number;
  readonly maximumDuration?: number;
}

interface BuffStackApplication extends BuffAudienceMetadata {
  readonly removedAt?: number;
  readonly at: number;
  readonly duration?: number;
  readonly expiresAt?: number;
  readonly stacks?: number;
  readonly extension?: boolean;
}

// Per history: its first `length` grants have all expired by `at`, so later queries of that history skip them.
const expiredGrantPrefixes = new WeakMap<readonly object[], { readonly at: number; readonly length: number }>();

interface DurationBoonCursor {
  readonly kind: string;
  readonly audience: Gw2BuffAudience;
  readonly companionId: string | null | undefined;
  at: number;
  length: number;
  previousTime: number;
  remaining: number;
}

const durationBoonCursors = new WeakMap<readonly object[], DurationBoonCursor[]>();

/** A duration pool and whether it is present; a pool ending exactly now is present with zero seconds left. */
export interface DurationPoolState {
  readonly remaining: number;
  readonly active: boolean;
}

/** Drains a pool from its last grant to `time`; the pool stays present through its own deadline. */
function durationPoolState(remaining: number, previousTime: number, time: number): DurationPoolState {
  const deadline = remaining === Infinity ? Infinity : gw2Time(previousTime + remaining);
  return {
    remaining: normalizeDurationPool(Math.max(0, remaining - Math.max(0, time - previousTime))),
    active: remaining > 0 && deadline >= time
  };
}

/** Advance append-only accepted pools once per recipient; backwards queries replay without changing grant history. */
export function orderedDurationBoonState(
  applications: readonly BuffStackApplication[],
  kind: string,
  time: number,
  audience: Gw2BuffAudience,
  companionId: string | null | undefined
): DurationPoolState {
  time = normalizeDurationPool(time);
  let cursors = durationBoonCursors.get(applications);

  if (!cursors) {
    cursors = [];
    durationBoonCursors.set(applications, cursors);
  }

  let cursor: DurationBoonCursor | undefined;
  for (let index = 0; index < cursors.length; index += 1) {
    const entry = cursors[index]!;

    if (entry.kind === kind && entry.audience === audience && entry.companionId === companionId) {
      cursor = entry;
      break;
    }
  }

  if (!cursor) {
    cursor = { kind, audience, companionId, at: time, length: 0, previousTime: time, remaining: 0 };
    cursors.push(cursor);
  }

  if (time < cursor.at || applications.length < cursor.length) {
    cursor.length = 0;
    cursor.previousTime = time;
    cursor.remaining = 0;
  }

  const maximum = durationStackingBoonCapSeconds(kind);
  for (; cursor.length < applications.length; cursor.length += 1) {
    const application = applications[cursor.length];
    const appliedAt = gw2Time(application.at);

    if (appliedAt > time) break;

    if (!buffMatchesAudience(application, audience, companionId)) continue;

    cursor.remaining = advanceDurationStack(cursor.remaining, application, cursor.previousTime, maximum);
    cursor.previousTime = appliedAt;
  }

  cursor.at = time;
  // Keep the checkpoint at the last grant, avoiding accumulated rounding from intermediate observations.
  return durationPoolState(cursor.remaining, cursor.previousTime, time);
}

/** Query only the supplied history; callers retain ownership of phase visibility and permanent assumptions. */
export function buffApplicationStacks<T extends BuffStackApplication>(
  applications: readonly T[],
  kind: string,
  time: number,
  maximum: number,
  {
    audience = RECIPIENT.SELF,
    companionId,
    duration,
    start = 0,
    ordered = false,
    includes
  }: {
    readonly audience?: Gw2BuffAudience;
    readonly companionId?: string | null;
    readonly duration?: (application: T) => number;
    readonly start?: number;
    readonly ordered?: boolean;
    readonly includes?: (application: T) => boolean;
  } = {}
): number {
  if (start >= applications.length) return 0;

  if (isDurationStackingBoon(kind)) {
    // Custom filters and duration callbacks may change between reads, so only canonical accepted queries reuse a pool.
    const state =
      ordered && !duration && !includes
        ? orderedDurationBoonState(applications, kind, time, audience, companionId)
        : durationStackState(applications, time, {
            includes:
              includes ?? ((application: T): boolean => buffMatchesAudience(application, audience, companionId)),
            duration,
            ordered,
            maximum: durationStackingBoonCapSeconds(kind)
          });
    return state.active ? clamp(1, 0, maximum) : 0;
  }

  let stacks = 0;

  // Canonicalize the query instant once as integer microseconds and reuse it across every window comparison.
  const atKey = timeKey(time);
  const at = atKey / 1_000_000;
  // Ordered accepted histories only append, so leading grants expired at one instant stay expired afterward.
  const reusable = ordered && start === 0 && !duration;
  const prefix = reusable ? expiredGrantPrefixes.get(applications) : undefined;
  let expiredThrough = prefix && prefix.at <= at ? prefix.length : start;
  for (let index = expiredThrough; index < applications.length; index += 1) {
    const application = applications[index]!;
    const startsAt = ordered ? gw2Time(application.at) : application.at;

    if (ordered && startsAt > at) break;

    let expiresAt: number | undefined;

    // Expiry hides a grant from every recipient, so the shared prefix grows before audience filtering.
    if (reusable && expiredThrough === index) {
      expiresAt = application.expiresAt ?? gw2EffectExpiresAt(application.at, application.duration || 0);

      if (expiresAt !== Infinity && atKey > timeKey(expiresAt)) {
        expiredThrough += 1;
        continue;
      }
    }

    if (includes ? !includes(application) : !buffMatchesAudience(application, audience, companionId)) continue;

    if (expiresAt === undefined) {
      expiresAt =
        application.expiresAt ??
        gw2EffectExpiresAt(application.at, duration ? duration(application) : application.duration || 0);
    }

    if (buffWindowActiveAtKey(atKey, startsAt, expiresAt, application.removedAt)) stacks += application.stacks || 1;
  }

  if (reusable && expiredThrough > (prefix?.length ?? 0))
    expiredGrantPrefixes.set(applications, { at, length: expiredThrough });

  return clamp(stacks, 0, Math.min(maximum, STANDARD_BOON_DEFINITIONS[kind]?.maximumStacks ?? Infinity));
}

/** Round final boon grants and extension amounts after bonuses, preserving application times and generic buffs. */
export function normalizeBoonDuration<
  T extends {
    readonly type: string;
    readonly kind?: unknown;
    readonly duration?: unknown;
    readonly maximumDuration?: unknown;
  }
>(event: T): T {
  // Per-grant limits apply after scaling to generic statuses as well as standard boons.
  if (event.type === 'buff' && event.duration != null && event.maximumDuration != null)
    event = { ...event, duration: Math.min(Number(event.duration), Number(event.maximumDuration)) };

  if (
    event.duration == null ||
    !(event.type === 'boon_extension' || (event.type === 'buff' && isStandardBoon(event.kind)))
  )
    return event;

  const duration = roundEffectDuration(Number(event.duration));
  return duration === event.duration ? event : { ...event, duration };
}

/** Records prepared buffs without pruning history so both phases can query earlier timestamps. */
export function recordBuffApplication(
  applicationsByKind: Map<string, Gw2TimedBuffApplication[]>,
  event: SimulationEvent
): Gw2TimedBuffApplication[] {
  event = normalizeBoonDuration(event);

  if (!event.resolvedAudience) throw new TypeError('Prepared buff events require resolvedAudience.');

  const kind = (event.kind || '').toLowerCase();
  const applications = applicationsByKind.get(kind) || [];
  const at = gw2Time(event.at);
  const duration = Math.max(0, event.duration || 0);
  applications.push({
    at,
    expiresAt: gw2EffectExpiresAt(at, duration),
    ...(isDurationStackingBoon(kind) ? { duration } : {}),
    stacks: Math.max(1, event.stacks || 1),
    source: event.source,
    event,
    resolvedAudience: event.resolvedAudience
  });
  applicationsByKind.set(kind, applications);
  return applications;
}

/** Restricts boon-only rules to GW2's standard boon set. */
export function isStandardBoon(kind: unknown): kind is BoonId {
  return typeof kind === 'string' && STANDARD_BOON_SET.has(kind as BoonId);
}

/** Returns whether repeated applications add duration instead of intensity. */
export function isDurationStackingBoon(kind: unknown): boolean {
  return isStandardBoon(kind) && DURATION_STACKING_BOON_CAPS.has(kind);
}

/** Returns the in-game duration cap for a duration-stacking boon. */
export function durationStackingBoonCapSeconds(kind: unknown): number {
  return (isStandardBoon(kind) ? DURATION_STACKING_BOON_CAPS.get(kind) : undefined) ?? GW2_BOON_DURATION_CAP_SECONDS;
}

/** Supplies shared labels and caps for standard boons so result views do not redeclare GW2 rules. */
export function standardBoonPresentation(kind: unknown): StandardBoonPresentation | null {
  if (!isStandardBoon(kind)) return null;

  return { ...STANDARD_BOON_DEFINITIONS[kind] };
}

const normalizeDurationPool = (value: number): number => (value === Infinity ? Infinity : canonicalTime(value));

/** Advance a pool to its next grant with shared caps and rounding; extensions cannot revive an expired pool. */
export function advanceDurationStack<T extends DurationStackApplication>(
  remaining: number,
  application: T,
  previousTime: number,
  maximum: number,
  duration?: (application: T) => number
): number {
  const appliedAt = gw2Time(Number(application.at));
  // An extension at the pool's exact deadline still finds the boon present.
  const active = remaining > 0 && (remaining === Infinity || gw2Time(previousTime + remaining) >= appliedAt);
  remaining = normalizeDurationPool(Math.max(0, remaining - Math.max(0, appliedAt - previousTime)));

  if (application.extension && !active) return remaining;

  const applicationDuration = duration
    ? duration(application)
    : application.duration == null
      ? Number(application.expiresAt) - appliedAt
      : Number(application.duration);
  const stacks = application.stacks == null ? 1 : Math.max(0, Number(application.stacks));
  remaining = normalizeDurationPool(
    Math.min(Math.max(0, maximum), remaining + Math.max(0, applicationDuration) * stacks)
  );
  return remaining > 0 ? normalizeDurationPool(gw2EffectExpiresAt(appliedAt, remaining) - appliedAt) : remaining;
}

/**
 * Returns the duration pool after chronological applications have added their seconds and the active pool has
 * drained at one second per second, together with its presence.
 */
export function durationStackState<T extends DurationStackApplication>(
  applications: Iterable<T>,
  time: number,
  { includes = () => true, duration, maximum = Infinity, ordered = false }: DurationStackOptions<T> = {}
): DurationPoolState {
  // Pool depletion uses the same precision as availability, so an expired pool cannot be revived by numeric noise.
  time = normalizeDurationPool(time);
  // Ordered indexes can stream recipient filtering without allocating and sorting another history for each query.
  const matching = ordered
    ? applications
    : [...applications].filter(includes).sort((left, right) => Number(left.at) - Number(right.at));
  let remaining = 0;
  let previousTime = time;
  for (const application of matching) {
    if (ordered && !includes(application)) continue;

    const appliedAt = gw2Time(Number(application.at));

    if (appliedAt > time) break;

    remaining = advanceDurationStack(remaining, application, previousTime, maximum, duration);
    previousTime = appliedAt;
  }

  return durationPoolState(remaining, previousTime, time);
}

/** Resolved recipients select player or companion grants independently of the author's display label. */
export function buffMatchesAudience(
  application: BuffAudienceMetadata,
  audience: Gw2BuffAudience,
  companionId?: string | null
): boolean {
  const resolvedAudience = application.resolvedAudience;

  if (!resolvedAudience) return false;

  if (audience === RECIPIENT.SELF) return resolvedAudience.includesSelf;

  if (!resolvedAudience.includesSummons) return false;

  const companionIds = resolvedAudience.companionIds;
  return (
    companionIds.length === 0 ||
    companionId === undefined ||
    (companionId !== null && companionIds.includes(companionId))
  );
}

const SELF: ResolvedEffectAudience = Object.freeze({
  includesSelf: true,
  includesSummons: false,
  alliedPlayerCount: 0,
  companionIds: [],
  recipientCount: 1
});

export interface BoonWindow {
  readonly start: number;
  readonly end: number;
  readonly active: boolean;
}

/** Sweep each audience's pool once, preserving resolved application order and time-dependent resource boundaries. */
export function prepareBoonWindows(
  events: readonly SimulationEvent[],
  kind: string,
  audience: Gw2BuffAudience,
  companionId?: string,
  resolved = false
): readonly BoonWindow[] {
  const applications = timedBuffApplicationsAt(
    events.filter((event) => !event.cancelled),
    kind,
    Infinity,
    0,
    resolved
  );
  const windows: BoonWindow[] = [];
  const maximum = durationStackingBoonCapSeconds(kind);
  let start = -Infinity;
  let remaining = 0;
  const appendUntil = (end: number): void => {
    if (end <= start) return;

    const expiresAt = gw2Time(Math.min(end, start + remaining));

    if (expiresAt > start) windows.push({ start, end: expiresAt, active: true });

    if (end > expiresAt) windows.push({ start: expiresAt, end, active: false });
  };

  for (const application of applications) {
    // Each companion has its own duration pool; unrelated recipients cannot extend its window.
    if (!buffMatchesAudience(application, audience, companionId)) continue;

    const at = application.at;
    appendUntil(at);
    remaining = advanceDurationStack(remaining, application, start, maximum);
    start = at;
  }

  appendUntil(Infinity);
  return windows;
}

/** Seek directly to the requested time, then clip prepared windows without replaying boon applications. */
export function* boonIntervalsFromWindows(windows: readonly BoonWindow[], start: number, end: number) {
  if (end <= start) return;

  let low = 0;
  let high = windows.length;
  while (low < high) {
    const middle = (low + high) >>> 1;

    if (windows[middle].end <= start) low = middle + 1;
    else high = middle;
  }

  for (let index = low; index < windows.length && windows[index].start < end; index += 1) {
    const window = windows[index];
    yield { start: Math.max(start, window.start), end: Math.min(end, window.end), active: window.active };
  }
}

/** Spend one self intensity stack, preserving other recipients and history; null means no stack was available. */
export function consumeBoonStack(
  kind: string,
  applications: readonly Gw2TimedBuffApplication[],
  at: number
): Gw2TimedBuffApplication[] | null {
  if (!isStandardBoon(kind) || isDurationStackingBoon(kind))
    throw new TypeError(`Cannot consume an intensity stack of ${kind}.`);

  const time = gw2Time(at);
  const selected = applications
    .filter(
      (application) =>
        application.resolvedAudience.includesSelf &&
        application.stacks > 0 &&
        buffWindowActive(time, application.at, application.expiresAt, application.removedAt)
    )
    .sort((left, right) => buffApplicationExpiry(left) - buffApplicationExpiry(right))[0];

  if (!selected) return null;

  const others = {
    ...selected.resolvedAudience,
    includesSelf: false,
    recipientCount: selected.resolvedAudience.recipientCount - 1
  };
  return applications.flatMap((application) =>
    application !== selected
      ? [application]
      : [
          { ...application, stacks: 1, removedAt: time, resolvedAudience: SELF },
          ...(application.stacks > 1
            ? [{ ...application, stacks: application.stacks - 1, resolvedAudience: SELF }]
            : []),
          ...(others.recipientCount > 0 ? [{ ...application, resolvedAudience: others }] : [])
        ]
  );
}

/** Live effects, replay and reports must extend the same boons for a given cast and audience. */
export function boonExtensionAppliesTo(event: SimulationEvent, kind: string): boolean {
  return (
    event.type === 'boon_extension' &&
    isStandardBoon(kind) &&
    (!event.kind || event.kind === kind) &&
    event.excludedKind !== kind &&
    (!event.extensionKinds || event.extensionKinds.includes(kind))
  );
}

/** Apply extensions at their own timestamp, keeping past observations and other recipients unchanged. */
export function applyBoonExtension(boons: Map<string, Gw2TimedBuffApplication[]>, event: SimulationEvent): void {
  event = normalizeBoonDuration(gw2Event(event));
  const duration = event.duration || 0;

  if (!(duration > 0)) return;

  for (const [kind, applications] of boons) {
    if (!boonExtensionAppliesTo(event, kind)) continue;

    const all = event.extensionAudience === 'all';

    if (isDurationStackingBoon(kind)) {
      const previous = applications.filter((application) => application.at <= event.at);
      const wildcardSummons = previous.some(
        (application) =>
          application.resolvedAudience.includesSummons && !application.resolvedAudience.companionIds.length
      );
      const companionIds = wildcardSummons
        ? []
        : [...new Set(previous.flatMap((application) => application.resolvedAudience.companionIds))];
      const includesSelf = previous.some((application) => application.resolvedAudience.includesSelf);
      const includesSummons = previous.some((application) => application.resolvedAudience.includesSummons);
      const alliedPlayerCount = Math.max(
        0,
        ...previous.map((application) => application.resolvedAudience.alliedPlayerCount || 0)
      );
      applications.push({
        at: event.at,
        duration,
        expiresAt: gw2EffectExpiresAt(event.at, duration),
        stacks: 1,
        extension: true,
        source: event.source,
        resolvedAudience: all
          ? {
              includesSelf,
              includesSummons,
              alliedPlayerCount,
              companionIds,
              recipientCount: Number(includesSelf) + alliedPlayerCount + companionIds.length + Number(wildcardSummons)
            }
          : SELF
      });
      continue;
    }

    // Intensity stacks keep their individual lifetimes; split at the extension boundary to preserve history. The
    // pre-extension segment is removed at the boundary so it never counts beside its extended successor.
    boons.set(
      kind,
      applications
        .flatMap((application) => {
          if (
            !buffWindowActive(event.at, application.at, application.expiresAt, application.removedAt) ||
            (!all && !application.resolvedAudience.includesSelf)
          )
            return [application];

          const others = {
            ...application.resolvedAudience,
            includesSelf: false,
            recipientCount: application.resolvedAudience.recipientCount - 1
          };
          return [
            { ...application, removedAt: event.at, resolvedAudience: all ? application.resolvedAudience : SELF },
            ...(!all && others.recipientCount > 0 ? [{ ...application, resolvedAudience: others }] : []),
            {
              ...application,
              at: event.at,
              expiresAt: gw2EffectExpiresAt(application.expiresAt, duration),
              resolvedAudience: all ? application.resolvedAudience : SELF
            }
          ];
        })
        .sort((left, right) => left.at - right.at)
    );
  }
}

/** Replay a kind's applications and extensions; resolved input is canonical execution history, otherwise scheduled. */
export function timedBuffApplicationsAt(
  events: readonly SimulationEvent[],
  kind: string,
  time: number,
  fallbackDuration = 0,
  resolved = false
): Gw2TimedBuffApplication[] {
  // Replay one accepted kind; extensions still apply only to standard boons.
  const applicationsByKind = new Map<string, Gw2TimedBuffApplication[]>();
  const through = time === Infinity ? Infinity : canonicalTime(time);
  const includes = (event: SimulationEvent): boolean =>
    ((event.type === 'buff' && String(event.kind).toLowerCase() === kind) || boonExtensionAppliesTo(event, kind)) &&
    event.at <= through;
  // Executed facts are already canonical and ordered by actual application, including priority and nested reactions.
  // Stream that history without allocating or sorting a replay copy; unsorted scheduled input still needs ordering.
  const relevant = resolved
    ? events
    : events
        .map(gw2Event)
        .filter(includes)
        .sort((left, right) => left.at - right.at || (eventCausalOrder(left) ?? 0) - (eventCausalOrder(right) ?? 0));
  for (const event of relevant) {
    if (resolved && !includes(event)) continue;

    if (event.type === 'buff')
      recordBuffApplication(applicationsByKind, { ...event, duration: event.duration ?? fallbackDuration });
    else applyBoonExtension(applicationsByKind, event);
  }

  return applicationsByKind.get(kind) || [];
}

export type Gw2BuffAudience = typeof RECIPIENT.SELF | typeof RECIPIENT.SUMMONS;

export interface Gw2TimedBuffApplication {
  readonly removedAt?: number;
  readonly event?: SimulationEvent;
  readonly extension?: boolean;
  readonly at: number;
  readonly duration?: number;
  readonly expiresAt: number;
  readonly stacks: number;
  readonly source?: string;
  readonly resolvedAudience: ResolvedEffectAudience;
}

// Small, side-effect-free GW2 rules shared by schedulers, resolvers, and
// profession adapters.

/** Power and Condition Damage granted by one stack of Might. */
export const MIGHT_ATTRIBUTE_BONUS_PER_STACK = 30;

/** Cap ordinary bonuses before adding uncapped effects; null samples generic duration without a named boon bonus. */
export function gw2BoonDurationMultiplier(boon: BoonId | null, stats: Gw2Stats, sigils: Gw2SigilSet = {}): number {
  const bonus =
    (stats.concentration || 0) / 1500 +
    (stats.boonDurationBonus || 0) / 100 +
    (boon == null ? 0 : (stats.boonDurationBonuses?.[boon] || 0) / 100) +
    (sigils.boonDurationBonus || 0) / 100;
  return clamp(1 + bonus, 1, 2) + Math.max(0, stats.uncappedBoonDurationBonus || 0) / 100;
}
