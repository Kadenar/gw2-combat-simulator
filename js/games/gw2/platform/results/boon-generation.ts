/** Account for generated boons on the player and one independent hypothetical ally. */
import {
  advanceDurationStack,
  applyBoonExtension,
  boonExtensionAppliesTo,
  durationStackingBoonCapSeconds,
  durationStackState,
  isDurationStackingBoon,
  isStandardBoon,
  normalizeBoonDuration,
  recordBuffApplication,
  standardBoonPresentation,
  type Gw2TimedBuffApplication
} from '#gw2/platform/combat/boons.js';
import { buffApplicationExpiry, buffWindowActive } from '#gw2/platform/combat/buff-expiry.js';
import { gw2Event, gw2Time } from '#gw2/platform/combat/clock.js';
import { observeBuffState } from '#gw2/platform/combat/effect-state.js';
import { ACTOR, BOON, RECIPIENT } from '#gw2/platform/constants.js';
import type { SimulationEvent } from '#gw2/platform/events/events.js';
import { EffectRecorder } from '#gw2/platform/results/effect-report.js';
import { createSustainedBoonCollector, generationApplies } from '#gw2/platform/results/sustained-boon-generation.js';
import { canonicalTime } from '#kernel/core/clock.js';
import { eventCausalOrder } from '#kernel/events/queue.js';

export interface BoonGeneration {
  readonly generatedStackSeconds: number;
}

export interface BoonGenerationByAudience {
  readonly intensityStacking: boolean;
  readonly self: BoonGeneration;
  readonly ally: BoonGeneration;
}

/** Coverage counts generated supply, including duration beyond the observation end. */
export interface BoonCoverage {
  readonly quickness: { readonly selfPercent: number; readonly allyPercent: number };
  readonly alacrity: { readonly selfPercent: number; readonly allyPercent: number };
}

/** A missing repeat rate is distinct from zero ally supply. */
export type SustainedAllyCoverage = Readonly<Record<keyof BoonCoverage, number | null>>;

/** Replay accepted grants and extensions against one history per recipient. Only in-window supply earns credit. */
function createBoonGenerationCollector(start: number, end: number) {
  const sustained = createSustainedBoonCollector();
  const recipients = [new Map<string, Gw2TimedBuffApplication[]>(), new Map<string, Gw2TimedBuffApplication[]>()];
  // Self and ally stack-seconds per boon. A boon granted only before the window is still listed with zero credit.
  const totals = new Map<string, [number, number]>();

  function record(input: SimulationEvent): void {
    if (
      input.cancelled ||
      input.actorType === ACTOR.ENVIRONMENT ||
      (input.type !== 'buff' && input.type !== 'boon_extension')
    )
      return;

    const event = normalizeBoonDuration(gw2Event(input));

    if (event.at >= end) return;

    sustained.observe(event);
    // Grants before combat entry still decide which boons a later extension can lengthen.
    const credited = event.at >= start;

    for (const [index, boons] of recipients.entries()) {
      const credit = (kind: string, amount: number): void => {
        sustained.credit(event, kind, index, amount);
        const values = totals.get(kind) ?? [0, 0];

        if (credited) values[index] += amount;

        totals.set(kind, values);
      };

      if (event.type === 'buff') {
        const kind = event.kind;

        if (!isStandardBoon(kind)) continue;

        // Party grants contribute once even when live allies are absent or the native recipient cap is small.
        // Named grants count only for ally 1 so per-player procs cannot multiply the hypothetical ally's supply.
        const applies = generationApplies(event, index);

        if (!applies) continue;

        credit(kind, Math.max(0, event.duration || 0) * Math.max(1, event.stacks || 1));
        recordBuffApplication(boons, {
          ...event,
          resolvedAudience: {
            includesSelf: true,
            includesSummons: false,
            alliedPlayerCount: 0,
            companionIds: [],
            recipientCount: 1
          }
        });
      } else {
        if (index > 0 && event.extensionAudience !== 'all') continue;

        for (const [kind, applications] of boons) {
          if (!boonExtensionAppliesTo(event, kind)) continue;

          const stacks = isDurationStackingBoon(kind)
            ? Number(
                durationStackState(applications, event.at, { maximum: durationStackingBoonCapSeconds(kind) }).active
              )
            : applications.reduce(
                (sum, application) =>
                  sum +
                  (buffWindowActive(event.at, application.at, application.expiresAt, application.removedAt)
                    ? application.stacks
                    : 0),
                0
              );
          credit(kind, stacks * Math.max(0, event.duration || 0));
        }

        applyBoonExtension(boons, { ...event, extensionAudience: RECIPIENT.SELF });
      }
    }
  }

  return {
    record,
    expect: (event: SimulationEvent, rejected: boolean) => sustained.expect(event, rejected),
    finish() {
      const boons = new Map<string, BoonGenerationByAudience>();
      for (const [kind, [self, ally]] of totals)
        boons.set(kind, {
          intensityStacking: kind === BOON.MIGHT || kind === BOON.STABILITY,
          self: { generatedStackSeconds: self },
          ally: { generatedStackSeconds: ally }
        });
      return {
        boons: boons as ReadonlyMap<string, BoonGenerationByAudience>,
        sustained: sustained.finish(start, end),
        allyApplications: recipients[1]! as ReadonlyMap<string, readonly Gw2TimedBuffApplication[]>
      };
    }
  };
}

/** Score runs need only the grants and extensions that can affect the two support boons. */
function affectsSupportBoons(event: SimulationEvent): boolean {
  return event.type === 'buff'
    ? event.kind === BOON.QUICKNESS || event.kind === BOON.ALACRITY
    : boonExtensionAppliesTo(event, BOON.QUICKNESS) || boonExtensionAppliesTo(event, BOON.ALACRITY);
}

/** Reuse the resolved history for charts. Scores retain only the applications needed to estimate repeated supply. */
export function createBoonGenerationReport(scope: 'all' | 'support' = 'all') {
  const rejectedByApplication = new Map<SimulationEvent, boolean>();
  const applications: SimulationEvent[] | null = scope === 'support' ? [] : null;
  return {
    // Charts replay the resolved history, so only support-scope scores keep their own copy.
    record(event: SimulationEvent): void {
      if (applications && affectsSupportBoons(event)) applications.push(event);
    },
    plan(event: SimulationEvent, rejected: boolean): void {
      if (!event.boonGeneration || (event.type !== 'buff' && event.type !== 'boon_extension')) return;

      if (applications && !affectsSupportBoons(event)) return;

      // Rejected applications complete their share of the planned batch with zero duration.
      rejectedByApplication.set(event, rejected);
    },
    reject(event: SimulationEvent): void {
      if (rejectedByApplication.has(event)) rejectedByApplication.set(event, true);
    },
    project(events: readonly SimulationEvent[], start: number, end: number) {
      return buildBoonGeneration(applications ?? events, start, end, rejectedByApplication);
    }
  };
}

/** Preserve null for incomplete sources so an optimizer minimum cannot accept a partial estimate. */
export function sustainedAllyCoverage(
  sustained: ReturnType<typeof buildBoonGeneration>['sustained']
): SustainedAllyCoverage {
  const percent = (kind: string) => (sustained[kind] ? sustained[kind].ally.percent : 0);
  return { quickness: percent('quickness'), alacrity: percent('alacrity') };
}

/** Register planned applications before replaying resolved grants and extensions in causal order. */
export function buildBoonGeneration(
  events: readonly SimulationEvent[],
  start: number,
  end: number,
  applications: Iterable<readonly [event: SimulationEvent, rejected: boolean]> = []
) {
  const collector = createBoonGenerationCollector(start, end);
  for (const [event, rejected] of applications) collector.expect(event, rejected);
  const ordered = [...events].sort(
    (left, right) => left.at - right.at || (eventCausalOrder(left) ?? 0) - (eventCausalOrder(right) ?? 0)
  );
  for (const event of ordered) collector.record(event);
  return collector.finish();
}

/** Use the DPS window as denominator while combat entry controls which applications receive credit. */
export function generatedBoonCoverage(
  boons: ReadonlyMap<string, BoonGenerationByAudience>,
  dpsWindow: number
): BoonCoverage {
  const coverage = (kind: string) => ({
    selfPercent: dpsWindow > 0 ? ((boons.get(kind)?.self.generatedStackSeconds ?? 0) / dpsWindow) * 100 : 0,
    allyPercent: dpsWindow > 0 ? ((boons.get(kind)?.ally.generatedStackSeconds ?? 0) / dpsWindow) * 100 : 0
  });
  return { quickness: coverage('quickness'), alacrity: coverage('alacrity') };
}

/** Project one hypothetical ally without changing live combat recipients. */
export function projectedPartyEffects(generation: ReturnType<typeof buildBoonGeneration>, end: number) {
  const recorder = new EffectRecorder();
  // Each track owns its capture scope, so unrelated grants never replay or clear its accepted history.
  for (const [kind, applications] of generation.allyApplications) {
    const recipientId = 'ally:1';
    const scope = `${recipientId}:${kind}`;
    const policy = { kind, maximumStacks: standardBoonPresentation(kind)?.maximumStacks };
    const duration = isDurationStackingBoon(kind);
    const template = observeBuffState(kind, [], 0, policy, recipientId);
    const maximum = durationStackingBoonCapSeconds(kind);
    const times = new Set([0, end]);
    for (const application of applications) {
      if (application.at <= end) times.add(application.at);

      // Extension splits end their earlier segment by removal, so boundaries use the actual end.
      const expiry = buffApplicationExpiry(application);

      if (expiry <= end) times.add(expiry);
    }

    // Generation histories are chronological, including extension splits; retain only live intensity windows.
    let next = 0;
    let live: Gw2TimedBuffApplication[] = [];
    let remaining = 0;
    let previousTime = 0;
    let source: SimulationEvent | undefined;
    for (const at of [...times].sort((a, b) => a - b)) {
      if (!duration) live = live.filter((application) => buffApplicationExpiry(application) > at);

      while (next < applications.length && applications[next]!.at <= at) {
        const application = applications[next++]!;

        if (duration) {
          remaining = advanceDurationStack(remaining, application, previousTime, maximum);
          previousTime = application.at;

          if (application.event) source = application.event;
        } else if (buffApplicationExpiry(application) > at) live.push(application);
      }

      const pool = duration ? canonicalTime(Math.max(0, remaining - Math.max(0, at - previousTime))) : 0;
      const state = duration
        ? { ...template, source, windows: pool > 0 ? [{ stacks: 1, expiresAt: gw2Time(at + pool) }] : [] }
        : observeBuffState(kind, live, at, policy, recipientId);
      recorder.capture(at, [{ ...state, origin: 'party-projection' }], scope);
    }
  }

  return recorder.finish(end);
}
