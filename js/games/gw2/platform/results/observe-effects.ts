import { GW2_STANDARD_BOONS, isStandardBoon, standardBoonPresentation } from '#gw2/platform/combat/boons.js';
import { effectStateRevision, type BuffStatePolicy, type EffectState } from '#gw2/platform/combat/effect-state.js';
import {
  canonicalTargetConditionName,
  conditionApplicationExpiry,
  conditionStackLimit,
  permanentTargetConditionStacks
} from '#gw2/platform/combat/state/targets.js';
import { RECIPIENT, STATUS } from '#gw2/platform/constants.js';
import type { RuntimeProfession } from '#gw2/platform/profession-definition/runtime-contract.js';
import type { Gw2ResolverConditionState } from '#gw2/platform/resolver/condition-resolution.js';
import type { EffectReportObserver } from '#gw2/platform/results/effect-report.js';
import type { Gw2Runtime } from '#gw2/platform/simulation/runtime-state.js';

type EffectObservationScope = 'all' | 'player-buffs';

const retirementObservations = new WeakMap<
  object,
  { count: number; states: WeakMap<readonly EffectState[], readonly EffectState[]> }
>();

// Shared policies are fixed; only owner contributions need rebuilding as live profession tuning changes.
const sharedPolicies: ReadonlyMap<string, BuffStatePolicy> = new Map([
  ...GW2_STANDARD_BOONS.map((kind): [string, BuffStatePolicy] => [
    kind,
    { kind, maximumStacks: standardBoonPresentation(kind)?.maximumStacks }
  ]),
  ...[STATUS.STEALTH, STATUS.SUPERSPEED].map((kind): [string, BuffStatePolicy] => [kind, { kind, maximumStacks: 1 }])
]);

const buffScopeKeys = new Map<string, string>();
const conditionScopeKeys = new Map<string, string>();

/** Returns the recorder scope for a buff kind. The string is built once per kind, so captures do not allocate it again. */
function buffScopeKey(kind: string): string {
  let key = buffScopeKeys.get(kind);

  if (key === undefined) {
    key = `buff:${kind}`;
    buffScopeKeys.set(kind, key);
  }

  return key;
}

/** Returns the recorder scope for a condition kind, built once per kind like the buff scope. */
function conditionScopeKey(kind: string): string {
  let key = conditionScopeKeys.get(kind);

  if (key === undefined) {
    key = `condition:${kind}`;
    conditionScopeKeys.set(kind, key);
  }

  return key;
}

interface PolicyCache {
  readonly equipmentRef: readonly BuffStatePolicy[];
  readonly equipmentMap: Map<string, BuffStatePolicy>;
  professionSnapshot?: readonly BuffStatePolicy[];
  merged: Map<string, BuffStatePolicy>;
}
const policyCaches = new WeakMap<object, PolicyCache>();

/** Compares two policy lists by position, using the scalar fields that decide a policy's caps, name, and owner. */
function sameBuffPolicies(
  left: readonly BuffStatePolicy[] | undefined,
  right: readonly BuffStatePolicy[] | undefined
): boolean {
  if (left === right) return true;

  const leftLen = left?.length ?? 0;
  const rightLen = right?.length ?? 0;

  if (leftLen !== rightLen) return false;

  for (let index = 0; index < leftLen; index += 1) {
    const a = left![index]!;
    const b = right![index]!;

    if (
      a !== b &&
      (a.kind !== b.kind ||
        a.owner !== b.owner ||
        a.name !== b.name ||
        a.maximumStacks !== b.maximumStacks ||
        a.maximumDuration !== b.maximumDuration)
    )
      return false;
  }

  return true;
}

/** Cache validated equipment and merged profession buff policies per runtime while honoring dynamic policy changes. */
function resolveBuffPolicies<T extends object>(
  runtime: Gw2Runtime<T>,
  profession: RuntimeProfession<T>
): ReadonlyMap<string, BuffStatePolicy> {
  const equipmentPolicies = runtime.equipmentBuffPolicies;
  let cache = policyCaches.get(runtime);

  if (!cache || cache.equipmentRef !== equipmentPolicies) {
    const equipmentMap = new Map<string, BuffStatePolicy>();
    for (let index = 0; index < equipmentPolicies.length; index += 1) {
      const policy = equipmentPolicies[index]!;

      if (sharedPolicies.has(policy.kind))
        throw new TypeError(`Duplicate equipment buff policy: ${policy.kind} (already owned by shared).`);

      if (equipmentMap.has(policy.kind))
        throw new TypeError(`Duplicate equipment buff policy: ${policy.kind} (already owned by equipment).`);

      equipmentMap.set(policy.kind, policy);
    }

    cache = { equipmentRef: equipmentPolicies, equipmentMap, merged: equipmentMap };
    policyCaches.set(runtime, cache);
  }

  const professionPolicies = profession.buffPolicies?.(runtime.mechanicQueries);

  if (!professionPolicies?.length) {
    if (cache.professionSnapshot !== undefined) {
      cache.professionSnapshot = undefined;
      cache.merged = cache.equipmentMap;
    }

    return cache.merged;
  }

  if (cache.professionSnapshot && sameBuffPolicies(cache.professionSnapshot, professionPolicies)) return cache.merged;

  const merged = new Map<string, BuffStatePolicy>();
  const snapshot: BuffStatePolicy[] = new Array(professionPolicies.length);
  for (let index = 0; index < professionPolicies.length; index += 1) {
    const policy = professionPolicies[index]!;

    if (sharedPolicies.has(policy.kind))
      throw new TypeError(`Duplicate profession buff policy: ${policy.kind} (already owned by shared).`);

    if (merged.has(policy.kind))
      throw new TypeError(`Duplicate profession buff policy: ${policy.kind} (already owned by profession).`);

    merged.set(policy.kind, policy);
    // Snapshot scalar policy fields so in-place test mutations still invalidate the merged cache.
    snapshot[index] = {
      kind: policy.kind,
      owner: policy.owner,
      name: policy.name,
      maximumStacks: policy.maximumStacks,
      maximumDuration: policy.maximumDuration
    };
  }

  for (const [kind, policy] of cache.equipmentMap) {
    if (merged.has(kind))
      throw new TypeError(`Duplicate equipment buff policy: ${kind} (already owned by profession).`);

    merged.set(kind, policy);
  }

  cache.professionSnapshot = snapshot;
  cache.merged = merged;
  return merged;
}

/** Select observation work before projecting tracks; native owners still replace only their own generic recipients. */
function visitRuntimeEffects<T extends object>(
  runtime: Gw2Runtime<T>,
  profession: RuntimeProfession<T>,
  visitor: (scope: string, states: readonly EffectState[]) => void,
  scope: EffectObservationScope = 'all',
  detachOwned = false
): void {
  const playerOnly = scope === 'player-buffs';
  // Reuse clipped scopes until another entity retires, preserving unchanged report capture identity.
  let retirement = playerOnly ? undefined : retirementObservations.get(runtime);

  if (
    !playerOnly &&
    runtime.liveEffects.queries.retirementCount &&
    retirement?.count !== runtime.liveEffects.queries.retirementCount
  ) {
    retirement = { count: runtime.liveEffects.queries.retirementCount, states: new WeakMap() };
    retirementObservations.set(runtime, retirement);
  }

  const visit = (scope: string, states: readonly EffectState[]): void => {
    if (!retirement) return visitor(scope, states);

    let clipped = retirement.states.get(states);

    if (!clipped) {
      clipped = states.map((state) => {
        const removedAt = state.recipient.startsWith('companion:')
          ? runtime.liveEffects.queries.companionRetiredAt(state.recipient.slice('companion:'.length))
          : undefined;
        return removedAt == null
          ? state
          : {
              ...state,
              // Retirement removes every window; natural deadlines stay in `expiresAt`.
              windows: state.windows.map((window) => ({
                ...window,
                removedAt: Math.min(window.removedAt ?? Infinity, removedAt)
              }))
            };
      });
      retirement.states.set(states, clipped);
    }

    visitor(scope, clipped);
  };

  const policies = resolveBuffPolicies(runtime, profession);

  // Retain native kind order and ownership without copying states that already carry a source or allocating maps when empty.
  const professionOwned = profession.observeEffects?.(runtime.mechanicQueries);
  const relicOwned = runtime.relic.observeEffects(runtime.time);
  const ownedCount = (professionOwned?.length ?? 0) + relicOwned.length;
  let ownedRecipients: Map<string, Set<string>> | undefined;
  let nativeScopes: Map<string, EffectState[]> | undefined;

  if (ownedCount > 0) {
    ownedRecipients = new Map();
    nativeScopes = new Map();
    const recordOwned = (list: readonly EffectState[] | undefined): void => {
      if (!list) return;

      for (let index = 0; index < list.length; index += 1) {
        const raw = list[index]!;
        let state = raw;

        if (!(playerOnly && (raw.recipient !== RECIPIENT.SELF || raw.category !== 'buff')) && raw.source == null) {
          // Native effects need only the latest source, not a snapshot of every prior application.
          const latest = runtime.liveEffects.queries.latestApplication(raw.kind, runtime.time)?.event;

          if (latest !== undefined) state = { ...raw, source: latest };
          else if (detachOwned) state = { ...raw };
        } else if (detachOwned) {
          // Public observation readers must not receive the profession's own mutable EffectState instance.
          state = { ...raw };
        }

        let recipients = ownedRecipients!.get(state.kind);

        if (!recipients) {
          recipients = new Set();
          ownedRecipients!.set(state.kind, recipients);
        }

        recipients.add(state.recipient);

        let scopeStates = nativeScopes!.get(state.kind);

        if (!scopeStates) {
          scopeStates = [];
          nativeScopes!.set(state.kind, scopeStates);
        }

        if (!playerOnly || state.recipient === RECIPIENT.SELF) scopeStates.push(state);
      }
    };

    recordOwned(professionOwned);
    recordOwned(relicOwned);
  }

  // Both stores share policy enforcement and recipient-specific native overrides.
  const visitStore = (kinds: readonly string[]): void => {
    for (let index = 0; index < kinds.length; index += 1) {
      const kind = kinds[index]!;
      // Registration makes new reportable effects declare their owner instead of silently bypassing caps.
      const policy = policies.get(kind) ?? sharedPolicies.get(kind);

      if (!policy) throw new TypeError(`Missing buff policy: ${kind}`);

      if (policy.owner === 'profession') continue;

      const recipients = ownedRecipients?.get(kind);

      if (playerOnly && recipients?.has(RECIPIENT.SELF)) continue;

      const generic = runtime.liveEffects.queries.effectStates(kind, runtime.time, policy, playerOnly);
      const native = nativeScopes?.get(kind);

      if (native) {
        for (let stateIndex = 0; stateIndex < generic.length; stateIndex += 1) {
          const state = generic[stateIndex]!;

          if (!recipients?.has(state.recipient)) native.push(state);
        }
      } else visit(buffScopeKey(kind), generic);
    }
  };

  if (playerOnly) {
    visitStore(runtime.liveEffects.queries.effectKinds('buff'));
  } else {
    visitStore(runtime.liveEffects.queries.effectKinds('boon'));
    visitStore(runtime.liveEffects.queries.effectKinds('buff'));
  }

  if (nativeScopes) for (const [kind, states] of nativeScopes) visit(buffScopeKey(kind), states);

  if (playerOnly) return;

  for (const [kind, state] of runtime.conditionState)
    visit(conditionScopeKey(kind), observeCondition(kind, state, runtime.time));
}

interface ConditionObservation {
  readonly revision: number;
  readonly at: number;
  readonly until: number;
  readonly liveStart: number;
  readonly states: readonly EffectState[];
}
const conditionObservations = new WeakMap<object, ConditionObservation>();

/** Retain accepted windows until a mutation or visibility boundary; damage ticks do not alter their lifetimes. */
function observeCondition(kind: string, state: Gw2ResolverConditionState, at: number): readonly EffectState[] {
  const previous = conditionObservations.get(state);
  const revision = effectStateRevision(state);

  if (previous && previous.revision === revision && at >= previous.at && at < previous.until) return previous.states;

  const stacks = state.stacks;
  const windows: Array<{ stacks: number; expiresAt: number }> = [];
  let until = Infinity;
  // Advance past permanently expired leading applications when time moves forward; earlier queries rescan from zero.
  let liveStart = previous && at >= previous.at ? previous.liveStart : 0;

  while (liveStart < stacks.length) {
    const application = stacks[liveStart]!;

    if (application.at > at || conditionApplicationExpiry(application) > at) break;

    liveStart += 1;
  }

  // Observe the canonical lifetime; presentation clipping must never shorten a live condition.
  for (let index = liveStart; index < stacks.length; index += 1) {
    const application = stacks[index]!;
    const expiresAt = conditionApplicationExpiry(application);

    if (application.at > at) until = Math.min(until, application.at);
    else if (expiresAt > at) {
      windows.push({ stacks: application.stacks, expiresAt });
      until = Math.min(until, expiresAt);
    }
  }

  const states: EffectState[] = [
    {
      kind,
      category: 'condition',
      recipient: 'target',
      origin: 'simulated',
      countLimit: conditionStackLimit(kind),
      durationLimit: null,
      measure: 'count',
      windows
    }
  ];
  conditionObservations.set(state, { revision, at, until, liveStart, states });
  return states;
}

/** Configuration assumptions have their own origin and never replace self-generated boon history. */
function observeAssumptions(runtime: Gw2Runtime): EffectState[] {
  const result: EffectState[] = [];
  for (const [kind, value] of Object.entries(runtime.config.boons ?? {})) {
    if (!value || !isStandardBoon(kind)) continue;

    result.push({
      kind,
      category: 'boon',
      recipient: RECIPIENT.SELF,
      origin: 'assumption',
      countLimit: standardBoonPresentation(kind)?.maximumStacks ?? 1,
      durationLimit: null,
      measure: 'count',
      windows: [{ stacks: value === true ? 1 : value, expiresAt: null }]
    });
  }

  for (const kind of new Set(Object.keys(runtime.config.target?.conditions ?? {}).map(canonicalTargetConditionName))) {
    const stacks = permanentTargetConditionStacks(runtime.config, kind);

    if (stacks > 0)
      result.push({
        kind,
        category: 'condition',
        recipient: 'target',
        origin: 'assumption',
        countLimit: conditionStackLimit(kind),
        durationLimit: null,
        measure: 'count',
        windows: [{ stacks, expiresAt: null }]
      });
  }

  return result;
}

/** Planning reads remain complete; hit diagnostics request only player buffs and omit configured assumptions. */
export function observeRuntimeEffects<T extends object>(
  runtime: Gw2Runtime<T>,
  profession: RuntimeProfession<T>,
  scope: EffectObservationScope = 'all'
): EffectState[] {
  const result: EffectState[] = [];
  visitRuntimeEffects(
    runtime,
    profession,
    (_scope, states) => {
      for (const state of states) if (scope === 'all' || state.category === 'buff') result.push(state);
    },
    scope,
    true
  );

  if (scope === 'all') result.push(...observeAssumptions(runtime));

  return result;
}

interface ScopeRecord {
  states: readonly EffectState[];
  seenAt: number;
}

interface RuntimeCapture {
  readonly recorder: EffectReportObserver;
  readonly scopes: Map<string, ScopeRecord>;
  generation: number;
}
const runtimeCaptures = new WeakMap<object, RuntimeCapture>();

/** Compare two scope snapshots using the same identity and window equality rules as EffectRecorder.capture. */
function sameEffectStateList(previous: readonly EffectState[], next: readonly EffectState[]): boolean {
  if (previous === next) return true;

  if (previous.length !== next.length) return false;

  for (let index = 0; index < previous.length; index += 1) {
    const a = previous[index]!;
    const b = next[index]!;

    if (a === b) continue;

    if (
      a.origin !== b.origin ||
      a.recipient !== b.recipient ||
      a.category !== b.category ||
      a.kind !== b.kind ||
      a.countLimit !== b.countLimit ||
      a.durationLimit !== b.durationLimit ||
      a.measure !== b.measure ||
      a.name !== b.name ||
      a.source?.eventOrder !== b.source?.eventOrder ||
      a.source?.at !== b.source?.at ||
      a.windows.length !== b.windows.length
    )
      return false;

    for (let windowIndex = 0; windowIndex < a.windows.length; windowIndex += 1) {
      const aw = a.windows[windowIndex]!;
      const bw = b.windows[windowIndex]!;

      if (
        aw.expiresAt !== bw.expiresAt ||
        aw.removedAt !== bw.removedAt ||
        aw.stacks !== bw.stacks ||
        aw.source?.eventOrder !== bw.source?.eventOrder ||
        aw.source?.at !== bw.source?.at
      )
        return false;
    }
  }

  return true;
}

/** Submit only changed complete scopes, while assumptions are recorded once and native owners remain live. */
export function captureRuntimeEffects<T extends object>(
  runtime: Gw2Runtime<T>,
  profession: RuntimeProfession<T>
): void {
  const recorder = runtime.effectRecorder;

  if (!recorder) return;

  let capture = runtimeCaptures.get(runtime);
  const initial = !capture || capture.recorder !== recorder;

  if (initial) {
    capture = { recorder, scopes: new Map(), generation: 0 };
    runtimeCaptures.set(runtime, capture);
  }

  // Stamp each visited scope with the current capture generation so omission detection allocates no Set per timestamp.
  const generation = ++capture!.generation;
  const scopes = capture!.scopes;
  let seenCount = 0;
  visitRuntimeEffects(runtime, profession, (scope, states) => {
    const record = scopes.get(scope);

    if (record) {
      if (record.seenAt !== generation) {
        record.seenAt = generation;
        seenCount += 1;
      }

      if (sameEffectStateList(record.states, states)) {
        record.states = states;
        return;
      }

      recorder.capture(runtime.time, states, scope);
      record.states = states;
    } else {
      recorder.capture(runtime.time, states, scope);
      scopes.set(scope, { states, seenAt: generation });
      seenCount += 1;
    }
  });

  // Omission clears only disappeared scopes; skip iterating when every existing scope was visited.
  if (seenCount < scopes.size) {
    for (const [scope, record] of scopes) {
      if (record.seenAt === generation) continue;

      recorder.capture(runtime.time, [], scope);
      scopes.delete(scope);
    }
  }

  if (initial) recorder.capture(runtime.time, observeAssumptions(runtime), 'assumptions');
}
