/** Projects accepted private grant histories into recipient states, reusing observations until their next boundary. */
import { buffMatchesAudience, type Gw2TimedBuffApplication } from '#gw2/platform/combat/boons.js';
import { buffApplicationExpiry } from '#gw2/platform/combat/buff-expiry.js';
import { observeBuffState, type BuffStatePolicy, type EffectState } from '#gw2/platform/combat/effect-state.js';
import { RECIPIENT } from '#gw2/platform/constants.js';

export interface BuffObservation {
  readonly applications: readonly Gw2TimedBuffApplication[];
  readonly length: number;
  readonly name: string | undefined;
  readonly maximumStacks: number | undefined;
  readonly maximumDuration: number | undefined;
  readonly at: number;
  readonly until: number;
  readonly selfStates: readonly EffectState[];
  readonly states: readonly EffectState[] | undefined;
  /** Incrementally scanned audience metadata for append-only live application histories. */
  readonly scannedLength: number;
  readonly allies: number;
  readonly wildcard: boolean;
  readonly companions: readonly string[];
  /** Leading entries strictly expired before `at`; monotonically advances when timestamps move forward. */
  readonly expiredPrefix: number;
}

/** Reuse accepted windows until a grant, replacement, policy change, or time boundary changes their meaning. */
export function observeGenericBuff(
  cache: Map<string, BuffObservation>,
  kind: string,
  applications: readonly Gw2TimedBuffApplication[],
  at: number,
  policy: BuffStatePolicy,
  playerOnly: boolean
): readonly EffectState[] {
  const previous = cache.get(kind);

  const reusable =
    previous &&
    at >= previous.at &&
    (at === previous.at || at < previous.until) &&
    previous.name === policy.name &&
    previous.maximumStacks === policy.maximumStacks &&
    previous.maximumDuration === policy.maximumDuration &&
    previous.applications === applications &&
    previous.length === applications.length;

  if (reusable && (playerOnly || previous.states)) return playerOnly ? previous.selfStates : previous.states!;

  const sameHistory =
    previous !== undefined && previous.applications === applications && previous.length <= applications.length;
  // Advance past leading grants that have already expired before `at` so intensity scans skip dead history.
  let expiredPrefix = sameHistory && at >= previous.at ? previous.expiredPrefix : 0;
  while (expiredPrefix < applications.length) {
    const application = applications[expiredPrefix]!;

    if (application.at > at || buffApplicationExpiry(application) >= at) break;

    expiredPrefix += 1;
  }

  // A diagnostic read can seed the self observation; a later report expands it without rebuilding player windows.
  const selfStates = reusable
    ? previous.selfStates
    : [
        observeBuffState(kind, applications, at, policy, RECIPIENT.SELF, undefined, {
          ordered: true,
          startIndex: expiredPrefix
        })
      ];
  const states = [...selfStates];
  let allies = sameHistory && previous.scannedLength > 0 ? previous.allies : 0;
  let wildcard = sameHistory && previous.scannedLength > 0 ? previous.wildcard : false;
  let scannedLength = sameHistory ? previous.scannedLength : 0;
  let companionSet: Set<string> | undefined;
  let companionsList: readonly string[] = sameHistory && scannedLength > 0 ? previous.companions : [];
  let until = Infinity;

  if (playerOnly) {
    // Player-only reads only need the next future application boundary after `at`.
    for (let index = applications.length - 1; index >= expiredPrefix; index -= 1) {
      const appAt = applications[index]!.at;

      if (appAt > at) until = Math.min(until, appAt);
      else break;
    }
  } else {
    // Only scan newly appended grants for recipient discovery instead of re-reading the entire history.
    for (let index = scannedLength; index < applications.length; index += 1) {
      const application = applications[index]!;
      const audience = application.resolvedAudience;

      if (audience.alliedPlayerCount > allies) allies = audience.alliedPlayerCount;

      if (audience.alliedPlayerIndex != null && audience.alliedPlayerIndex > allies)
        allies = audience.alliedPlayerIndex;

      if (audience.companionIds.length) {
        if (!companionSet) companionSet = new Set(companionsList);

        for (let cIndex = 0; cIndex < audience.companionIds.length; cIndex += 1)
          companionSet.add(audience.companionIds[cIndex]!);
      }

      if (audience.includesSummons && !audience.companionIds.length) wildcard = true;
    }

    scannedLength = applications.length;

    if (companionSet) companionsList = [...companionSet];

    // Check trailing entries for any future application timestamps.
    for (let index = applications.length - 1; index >= expiredPrefix; index -= 1) {
      const appAt = applications[index]!.at;

      if (appAt > at) until = Math.min(until, appAt);
      else break;
    }

    for (let index = 1; index <= allies; index++)
      states.push(
        observeBuffState(
          kind,
          applications,
          at,
          policy,
          `ally:${index}`,
          (application) =>
            application.resolvedAudience.alliedPlayerIndex != null
              ? application.resolvedAudience.alliedPlayerIndex === index
              : application.resolvedAudience.alliedPlayerCount >= index,
          { ordered: true, startIndex: expiredPrefix }
        )
      );
    for (let index = 0; index < companionsList.length; index += 1) {
      const id = companionsList[index]!;
      states.push(
        observeBuffState(
          kind,
          applications,
          at,
          policy,
          `companion:${id}`,
          (application) => buffMatchesAudience(application, RECIPIENT.SUMMONS, id),
          { ordered: true, startIndex: expiredPrefix, companionId: id }
        )
      );
    }

    if (wildcard)
      states.push(
        observeBuffState(
          kind,
          applications,
          at,
          policy,
          'companions:*',
          (application) =>
            application.resolvedAudience.includesSummons && !application.resolvedAudience.companionIds.length,
          { ordered: true, startIndex: expiredPrefix }
        )
      );
  }

  // Duration pools can outlive individual grants; invalidate at the resolved deadline, not the grant's expiry.
  // A removed window invalidates at its removal rather than its natural deadline.
  for (let stateIndex = 0; stateIndex < states.length; stateIndex += 1) {
    const windows = states[stateIndex]!.windows;
    for (let windowIndex = 0; windowIndex < windows.length; windowIndex += 1) {
      const end = buffApplicationExpiry(windows[windowIndex]!);

      if (end >= at && end < until) until = end;
    }
  }

  cache.set(kind, {
    applications,
    length: applications.length,
    name: policy.name,
    maximumStacks: policy.maximumStacks,
    maximumDuration: policy.maximumDuration,
    at,
    until,
    selfStates,
    states: playerOnly ? undefined : states,
    scannedLength,
    allies,
    wildcard,
    companions: companionsList,
    expiredPrefix
  });
  return playerOnly ? selfStates : states;
}
