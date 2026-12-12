import {
  durationStackingBoonCapSeconds,
  durationStackState,
  isDurationStackingBoon,
  orderedDurationBoonState,
  type Gw2TimedBuffApplication
} from '#gw2/platform/combat/boons.js';
import { buffApplicationExpiry, buffWindowActive } from '#gw2/platform/combat/buff-expiry.js';
import { gw2Time } from '#gw2/platform/combat/clock.js';
import { BOON, RECIPIENT } from '#gw2/platform/constants.js';
import type { SimulationEvent } from '#gw2/platform/events/events.js';
import { clamp } from '#kernel/core/numeric.js';

/** Detached observations of existing gameplay owners; these are never a second mutable combat pool. */
export interface EffectState<Source = SimulationEvent> {
  readonly kind: string;
  readonly category: 'boon' | 'buff' | 'condition';
  readonly recipient: string;
  readonly origin: 'simulated' | 'assumption' | 'party-projection';
  readonly name?: string;
  readonly countLimit: number | null;
  readonly durationLimit: number | null;
  readonly measure: 'count' | 'remaining-duration';
  readonly windows: readonly {
    /** Natural deadline; null means permanent. */
    readonly expiresAt: number | null;
    /** Explicit removal, such as consumption or companion retirement, closes the window at this instant. */
    readonly removedAt?: number;
    readonly stacks: number;
    readonly source?: Source;
  }[];
  readonly source?: Source;
}

/** Every generic buff has an explicit gameplay policy; tuning is resolved by its native owner. */
export interface BuffStatePolicy {
  /** Profession pools replace all generic recipient histories for this effect. */
  readonly owner?: 'profession';
  readonly kind: string;
  /** Stable display identity belongs to the buff owner, independent of the granting skill. */
  readonly name?: string;
  readonly maximumStacks?: number;
  readonly maximumDuration?: number;
}

/** Expose the existing mechanic's independent deadlines without copying its grant or consumption algorithm. */
export function timedEffectState(
  kind: string,
  windows: EffectState['windows'],
  countLimit: number | null = null,
  options: Partial<Omit<EffectState, 'kind' | 'windows' | 'countLimit'>> = {}
): EffectState {
  return {
    kind,
    category: 'buff',
    recipient: RECIPIENT.SELF,
    origin: 'simulated',
    countLimit,
    durationLimit: null,
    measure: 'count',
    ...options,
    windows
  };
}

/** Sum live window stacks and track the latest deadline and source in one allocation-free pass. */
function windowValue<Source>(
  state: EffectState<Source>,
  at: number,
  interval: boolean
): { count: number; expiresAt: number | null; source?: Source } {
  const windows = state.windows;
  let totalStacks = 0;
  let hasPermanent = false;
  let maxExpiry = at;
  let lastSource: Source | undefined;

  for (let index = 0; index < windows.length; index += 1) {
    const window = windows[index]!;

    if (!(window.stacks > 0)) continue;

    const rawExpiresAt = window.expiresAt ?? Infinity;
    const removedAt = window.removedAt;
    const live = interval
      ? rawExpiresAt > at && !(removedAt != null && removedAt <= at)
      : buffWindowActive(at, -Infinity, rawExpiresAt, removedAt);

    if (!live) continue;

    totalStacks += window.stacks;

    if (window.expiresAt == null && removedAt == null) {
      hasPermanent = true;
    } else if (!hasPermanent) {
      const expiry = buffApplicationExpiry(window);

      if (expiry > maxExpiry) maxExpiry = expiry;
    }

    lastSource = window.source;
  }

  const count = clamp(totalStacks, 0, state.countLimit ?? Infinity);
  return {
    count,
    expiresAt: hasPermanent ? null : maxExpiry,
    source: lastSource ?? state.source
  };
}

/**
 * Value at an instant: a buff window ending exactly then still counts, matching gameplay tied to its deadline.
 * Target conditions keep half-open lifetimes, and explicit removal always closes a window at its instant.
 */
export function effectStateValue<Source>(
  state: EffectState<Source>,
  at: number
): { count: number; expiresAt: number | null; source?: Source } {
  return windowValue(state, at, state.category === 'condition');
}

/** Value over the interval starting at `at`; a window ending exactly then has no remaining extent. */
export function effectStateIntervalValue<Source>(
  state: EffectState<Source>,
  at: number
): { count: number; expiresAt: number | null; source?: Source } {
  return windowValue(state, at, true);
}

/** Project a single active buff. Zero is an absent deadline and Infinity lasts until the owner clears it. */
export function timedBuffWindow(kind: string, name: string, expiresAt: number): EffectState {
  return timedEffectState(
    kind,
    expiresAt > 0 ? [{ stacks: 1, expiresAt: expiresAt === Infinity ? null : expiresAt }] : [],
    1,
    { name }
  );
}

const DEFAULT_INCLUDES_SELF = (application: Gw2TimedBuffApplication) => application.resolvedAudience.includesSelf;

/** Observe already resolved boon storage, preserving recipient-specific duration pools and absolute deadlines. */
export function observeBuffState(
  kind: string,
  applications: readonly Gw2TimedBuffApplication[],
  at: number,
  policy: BuffStatePolicy,
  recipient: string = RECIPIENT.SELF,
  includes = DEFAULT_INCLUDES_SELF,
  options?: { readonly ordered?: boolean; readonly startIndex?: number; readonly companionId?: string }
): EffectState {
  const duration = isDurationStackingBoon(kind);
  const ordered = options?.ordered === true;
  let pool: { readonly remaining: number; readonly active: boolean } | null = null;

  if (duration) {
    // Chronological self and companion stores reuse the incremental duration cursor; allies stream without sorting.
    if (ordered && recipient === RECIPIENT.SELF && includes === DEFAULT_INCLUDES_SELF) {
      pool = orderedDurationBoonState(applications, kind, at, RECIPIENT.SELF, undefined);
    } else if (ordered && options.companionId !== undefined) {
      pool = orderedDurationBoonState(applications, kind, at, RECIPIENT.SUMMONS, options.companionId);
    } else {
      pool = durationStackState(applications, at, {
        includes,
        maximum: durationStackingBoonCapSeconds(kind),
        ordered
      });
    }
  }

  // The last eligible grant supplies the chart label. Duration pools retain their latest source across expiries.
  let source: SimulationEvent | undefined;
  for (let index = applications.length - 1; index >= 0; index--) {
    const application = applications[index]!;

    if (
      application.event &&
      application.at <= at &&
      includes(application) &&
      (duration || buffWindowActive(at, application.at, application.expiresAt, application.removedAt))
    ) {
      source = application.event;
      break;
    }
  }

  let windows: EffectState['windows'];

  if (duration) {
    windows = pool!.active ? [{ stacks: 1, expiresAt: gw2Time(at + pool!.remaining) }] : [];
  } else {
    const live: Array<{
      readonly stacks: number;
      readonly expiresAt: number | null;
      readonly removedAt?: number;
      readonly source?: SimulationEvent;
    }> = [];
    const startIndex = options?.startIndex ?? 0;
    for (let index = startIndex; index < applications.length; index += 1) {
      const application = applications[index]!;

      if (ordered && application.at > at) break;

      if (includes(application) && buffWindowActive(at, application.at, application.expiresAt, application.removedAt)) {
        live.push(
          application.removedAt == null
            ? { stacks: application.stacks, expiresAt: application.expiresAt, source: application.event }
            : {
                stacks: application.stacks,
                expiresAt: application.expiresAt,
                removedAt: application.removedAt,
                source: application.event
              }
        );
      }
    }

    windows = live;
  }

  return {
    kind,
    category: duration || kind === BOON.MIGHT || kind === BOON.STABILITY || kind === BOON.AEGIS ? 'boon' : 'buff',
    name: policy.name,
    recipient,
    origin: 'simulated',
    source,
    countLimit: duration ? 1 : (policy.maximumStacks ?? null),
    durationLimit: duration ? durationStackingBoonCapSeconds(kind) : (policy.maximumDuration ?? null),
    measure: duration || policy.maximumDuration != null ? 'remaining-duration' : 'count',
    // Keep a stable execution-clock deadline so floating-point drift cannot create extra chart transitions.
    windows
  };
}

// Revisions describe accepted mutations without copying combat state or retaining completed simulations.
const revisions = new WeakMap<object, number>();

/** Invalidate observations when an owner changes windows, including in-place expiry changes. */
export function reviseEffectState(owner: object): void {
  revisions.set(owner, effectStateRevision(owner) + 1);
}

/** Observers can check an owner's revision without scanning its historical applications. */
export function effectStateRevision(owner: object): number {
  return revisions.get(owner) ?? 0;
}
