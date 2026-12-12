/** Owns accepted condition lifetimes, retirement, and payouts while exposing read-only observations. */
import {
  conditionApplicationDuration,
  type Gw2ConditionDurationTrace
} from '#gw2/platform/combat-calculation/combat-query.js';
import { gw2Event, gw2Time } from '#gw2/platform/combat/clock.js';
import { normalizeConditionTickOffsetMs } from '#gw2/platform/combat/condition-clock.js';
import { reviseEffectState } from '#gw2/platform/combat/effect-state.js';
import { CONDITION_FORMULAS, conditionTickDamage } from '#gw2/platform/combat/formulas.js';
import type { Gw2ModifierContribution } from '#gw2/platform/combat/modifiers.js';
import { conditionDamageOwner, isIndependentConditionOwner } from '#gw2/platform/combat/state/event-ownership.js';
import type { Gw2RuntimeConditionEntry } from '#gw2/platform/combat/state/targets.js';
import {
  conditionApplicationExpiry,
  conditionStackLimit,
  createPermanentTargetConditionStacks,
  GW2_DAMAGING_CONDITIONS,
  runtimeTargetConditionStacks
} from '#gw2/platform/combat/state/targets.js';
import { ACTOR, CONDITION } from '#gw2/platform/constants.js';
import type { EffectExpansionBudget } from '#gw2/platform/effects/expansion-budget.js';
import type { Gw2ConditionCalculation, MutablePacket, SimulationEventBase } from '#gw2/platform/events/events.js';
import type { Gw2ResolverEvent } from '#gw2/platform/events/resolver-event.js';
import type { ConditionDamageTick } from '#gw2/platform/resolver/resolved-packet-history.js';
import type { Gw2ResolverRuntime } from '#gw2/platform/resolver/runtime-state.js';
import type { Gw2ConditionWorkEvent, Gw2ResolverReactionRegistry } from '#gw2/platform/resolver/types.js';
import { timeKey } from '#kernel/core/clock.js';
import { roundHalfToEven } from '#kernel/core/numeric.js';

interface CreateGw2ConditionResolutionOptions {
  readonly expansionBudget: EffectExpansionBudget;
  readonly reactions: Gw2ResolverReactionRegistry;
  readonly config?: Gw2ResolverRuntime['config'];
}

/**
 * Creates timestamp-aware condition resolution shared by GW2 professions.
 * Successful applications dispatch after state insertion and tick scheduling.
 */
export function createGw2ConditionResolution({
  expansionBudget,
  reactions,
  config = {}
}: CreateGw2ConditionResolutionOptions): Readonly<Gw2ConditionResolution> {
  const conditionState = new Map<string, ConditionState>();
  const environmentConditions = new Map<string, Gw2EnvironmentConditionState>();
  const groupHandles = new WeakMap<object, Gw2ResolverConditionGroup>();
  let conditionBufferAt: number | undefined;
  let conditionBufferedAt: number | undefined;
  const permanentTargetConditionStacks = createPermanentTargetConditionStacks(config);
  const environmentWakes = new Map<string, Gw2ResolverEvent>();
  // Equal-weight stacks expanded from one packet have identical attribute inputs, but retain separate damage records.
  const attributeBatches = new WeakMap<ConditionApplication, object>();
  // Natural expiry is fixed at acceptance, so each instant's applications are found without scanning every owner.
  const expiryBuckets = new Map<number, Gw2ConditionExpiryBucket>();
  // A binary min-heap of those instants yields the sampler's next expiry wake.
  const expiryHeap: Gw2ConditionExpiryBucket[] = [];
  let bufferWake: Gw2ResolverEvent | undefined;
  const offsetUs = normalizeConditionTickOffsetMs(config.conditionTickOffsetMs) * 1000;
  // One payout instant in microseconds. Payouts repeat every second from it. The provisional clock counts from
  // the combat boundary, moved earlier by the configured offset, until an opening strike anchors it to first damage.
  let clockOriginUs = -offsetUs;

  // Scheduling and sampling share one phase, including provisional payouts before the first strike.
  function isPulseAt(at: number): boolean {
    return (timeKey(at) - clockOriginUs) % 1_000_000 === 0;
  }

  // Integer microsecond arithmetic keeps every later payout exactly on the origin's phase.
  function nextPulseAt(after: number): number {
    return (clockOriginUs + (Math.floor((timeKey(after) - clockOriginUs) / 1_000_000) + 1) * 1_000_000) / 1_000_000;
  }

  function activeConditionStackCount(ctx: Gw2ResolverRuntime, name: string, at: number): number {
    // Target configuration represents ambient stacks that have no application
    // event, so it is added separately from player-created stack state.
    return Math.min(
      conditionStackLimit(name) ?? Infinity,
      permanentTargetConditionStacks(name) + runtimeTargetConditionStacks(ctx, name, at)
    );
  }

  function conditionRate(ctx: Gw2ResolverRuntime, name: string, conditionDamage: number): number {
    // The shared formula owns Torment's target-motion branch; Confusion adds configured activation damage below.
    let rate = conditionTickDamage(name, conditionDamage, { stationary: !ctx.config.target?.moving });

    if (name === CONDITION.CONFUSION) {
      const formula = CONDITION_FORMULAS.Confusion;
      rate +=
        (ctx.config.target?.confusionActivationsPerSecond || 0) *
        (formula.activationBase + formula.activationScaling * conditionDamage);
    }

    return rate;
  }

  function ensureConditionState(name: string): ConditionState {
    if (!conditionState.has(name)) {
      conditionState.set(name, { stacks: [] });
    }

    return conditionState.get(name)!;
  }

  /**
   * Start all owners on the same pull-relative schedule. Time spent preparing cannot shift the first payout.
   */
  function initializeClock(ctx: Gw2ResolverRuntime, at: number): void {
    clockOriginUs = timeKey(at) - offsetUs;

    // Authored squad DPS already includes all non-player damage, including their conditions.
    if (ctx.encounter) return;

    for (const condition of GW2_DAMAGING_CONDITIONS) {
      const stacks = permanentTargetConditionStacks(condition);

      if (!(stacks > 0)) continue;

      environmentConditions.set(condition, {
        name: condition,
        stacks
      });
    }

    scheduleEnvironment(ctx, at);

    if (environmentConditions.size) scheduleBuffer(ctx, at);
  }

  function scheduleEnvironment(ctx: Gw2ResolverRuntime, after: number): void {
    for (const { name: condition, stacks } of environmentConditions.values()) {
      // Keep one successor per condition even before rotation end is known; rephasing cancels its predecessor.
      const previous = environmentWakes.get(condition);

      if (previous) ctx.queue.cancel(previous);

      const at = nextPulseAt(after);

      if (ctx.horizon != null && at > ctx.horizon) continue;

      environmentWakes.set(
        condition,
        ctx.queue.enqueue({
          type: 'condition_tick',
          at,
          source: 'Environment',
          sourceId: `environment.target-condition.${condition.toLowerCase()}`,
          actorType: ACTOR.ENVIRONMENT,
          ownerActorType: ACTOR.ENVIRONMENT,
          condition,
          stacks,
          fraction: 1
        })
      );
    }
  }

  /** Replace provisional wakes once first damage establishes fight time; pre-fight accrual cannot fund later ticks. */
  function startDamageClock(ctx: Gw2ResolverRuntime, source: 'strike' | 'condition'): void {
    const at = ctx.firstHitTime!;

    // An opening condition payout must finish its owner batch on the existing phase without losing buffered damage.
    if (source === 'condition') return;

    // An opening strike anchors the clock to first damage, moved earlier by the configured offset.
    const nextOriginUs = timeKey(at) - offsetUs;
    // A strike that lands on the provisional phase keeps every scheduled wake and its ambient payouts.
    const rephase = (nextOriginUs - clockOriginUs) % 1_000_000 !== 0;
    clockOriginUs = nextOriginUs;

    for (const state of conditionState.values()) {
      for (const group of state.groups?.values() ?? []) {
        // Exposure before the opening strike is discarded on either phase, so a matching phase cannot carry it over.
        for (const application of group.applications) {
          application.settledThrough = Math.min(application.naturalExpiresAt, at);
          application.bufferedRawDamage = 0;
          application.bufferedDurationUs = 0;
        }

        pruneGroup(group, at);

        if (rephase) group.nextPulseAt = nextPulseAt(at);

        scheduleGroup(ctx, group);
      }
    }

    if (!rephase) return;

    for (const entry of environmentConditions.values()) entry.bufferedRate = 0;
    scheduleEnvironment(ctx, at);
    conditionBufferAt = undefined;
    scheduleBuffer(ctx, at);
  }

  /** Retirement cancels unpaid damage even after natural expiry, without changing damage already settled. */
  function retireCompanionConditions(companionId: string, at: number): void {
    for (const state of conditionState.values()) {
      let shortened = false;
      for (const application of state.stacks) {
        if (!isIndependentConditionOwner(application) || application.summonOwner !== companionId) continue;

        shortened ||= conditionApplicationExpiry(application) > at;
        application.removedAt = Math.min(application.removedAt ?? Infinity, at);
      }

      if (shortened) reviseEffectState(state);
    }
    // Existing wakes discard removed applications in queue order, including same-time retirement reactions.
  }

  function isRemoved(application: ConditionApplication, at: number): boolean {
    return application.removedAt != null && gw2Time(application.removedAt) <= at;
  }

  /** Keep only unsettled, uncancelled applications so wake scans never grow with encounter history. */
  function pruneGroup(group: Gw2ResolverConditionGroup, at: number): void {
    group.applications = group.applications.filter(
      (application) =>
        !isRemoved(application, at) &&
        (application.bufferedDurationUs > 0 || application.settledThrough < application.naturalExpiresAt)
    );
  }

  /** Record an accepted application under its natural expiry so its expiry sample and wake need no owner scan. */
  function indexExpiry(application: ConditionApplication): void {
    const key = timeKey(application.naturalExpiresAt);
    let bucket = expiryBuckets.get(key);

    if (!bucket) {
      bucket = { at: application.naturalExpiresAt, key, applications: [] };
      expiryBuckets.set(key, bucket);
      // Sift the new instant up until its parent is no later.
      let index = expiryHeap.push(bucket) - 1;
      while (index > 0) {
        const parent = (index - 1) >> 1;

        if (expiryHeap[parent].key <= key) break;

        expiryHeap[index] = expiryHeap[parent];
        index = parent;
      }

      expiryHeap[index] = bucket;
    }

    bucket.applications.push(application);
  }

  /** Drop the earliest indexed instant and restore heap order from the root. */
  function discardEarliestExpiry(): void {
    expiryBuckets.delete(expiryHeap[0].key);
    const last = expiryHeap.pop()!;

    if (!expiryHeap.length) return;

    let index = 0;
    for (;;) {
      let child = index * 2 + 1;

      if (child >= expiryHeap.length) break;

      if (child + 1 < expiryHeap.length && expiryHeap[child + 1].key < expiryHeap[child].key) child += 1;

      if (expiryHeap[child].key >= last.key) break;

      expiryHeap[index] = expiryHeap[child];
      index = child;
    }

    expiryHeap[index] = last;
  }

  /** The next expiry that still has a live application; passed and fully removed instants leave the index for good. */
  function nextLiveExpiry(after: number): number | undefined {
    while (expiryHeap.length) {
      const bucket = expiryHeap[0];

      // Removal is permanent, so an instant whose applications are all removed can never need a sample again.
      if (bucket.at > after && bucket.applications.some((application) => !isRemoved(application, after)))
        return bucket.at;

      discardEarliestExpiry();
    }

    return undefined;
  }

  /** Maintain one effective owner/condition wake on the target clock; expiry remainders wait for that pulse. */
  function scheduleGroup(ctx: Gw2ResolverRuntime, group: Gw2ResolverConditionGroup): void {
    if (!group.applications.length) {
      conditionState.get(group.condition)?.groups?.delete(group.owner);
      group.wakeToken += 1;
      group.wakeAt = null;
      return;
    }

    const at = group.nextPulseAt;

    if (group.wakeAt === at) return;

    group.wakeAt = at;
    group.wakeToken += 1;

    if (ctx.horizon != null && at > ctx.horizon) return;

    // Shared pulses have no application causal order. Restore inheritance for other derived events.
    const causalOrder = ctx.queue.currentCausalOrder;
    ctx.queue.currentCausalOrder = null;
    try {
      ctx.queue.enqueue({
        type: 'condition_tick',
        at,
        source: 'Condition',
        sourceId: `condition.${group.condition.toLowerCase()}`,
        actorType: ACTOR.EFFECT,
        condition: group.condition,
        conditionGroup: group.handle,
        wakeToken: group.wakeToken
      });
    } finally {
      ctx.queue.currentCausalOrder = causalOrder;
    }
  }

  /** Sample at whole-second pulses and exact expirations, without stepping through intervening milliseconds. */
  function scheduleBuffer(ctx: Gw2ResolverRuntime, after: number, newExpiresAt?: number): void {
    let at = nextPulseAt(after);
    let active = environmentConditions.size > 0;

    if (newExpiresAt !== undefined) {
      // Existing applications already have a queued sample; only the new expiry can bring it forward.
      at = Math.min(at, newExpiresAt);
      active = true;
    } else {
      // After a sample, the expiry index supplies both continued work and the next expiry without rescanning owners.
      const expiry = nextLiveExpiry(after);

      if (expiry !== undefined) {
        active = true;
        at = Math.min(at, expiry);
      }
    }

    if (!active || (conditionBufferAt != null && conditionBufferAt <= at) || (ctx.horizon != null && at > ctx.horizon))
      return;

    if (bufferWake && bufferWake.at > after) ctx.queue.cancel(bufferWake);

    conditionBufferAt = at;
    const causalOrder = ctx.queue.currentCausalOrder;
    ctx.queue.currentCausalOrder = null;
    try {
      bufferWake = ctx.queue.enqueue({
        type: 'condition_buffer',
        at,
        source: 'Condition',
        sourceId: 'condition.buffer',
        actorType: ACTOR.EFFECT
      });
    } finally {
      ctx.queue.currentCausalOrder = causalOrder;
    }
  }

  // Cache each application's static condition-damage profile key once at application time instead of per tick.
  // Keep distinct sources, owners, skills, and fractional stack weights separate to match the observation contract.
  const applicationProfileKeys = new WeakMap<ConditionApplication, string | null>();
  const computeConditionDamageProfileKey = (
    ctx: Gw2ResolverRuntime,
    application: ConditionApplication
  ): string | null => {
    if (application.metadata !== undefined || application.weaponSwapFromSet != null) return null;

    const targetKey = application.encounterTargetKey ?? '';

    if (
      (application.actorType === ACTOR.PLAYER &&
        (application.ownerActorType == null || application.ownerActorType === ACTOR.PLAYER)) ||
      (application.actorType === ACTOR.SUMMON && !isIndependentConditionOwner(application))
    ) {
      if (
        application.independentSummonStrike === true ||
        application.summonUsesOwnBoons === true ||
        application.summonIgnoresBoons === true
      )
        return null;

      // Include the originating skill's weapon because weapon-gated attribute traits (e.g. Blademaster) inspect it.
      // Isolated unit tests may supply partial helper stubs without a skill catalog map.
      const skillsById = (ctx.helpers as { readonly skillsById?: ReadonlyMap<unknown, { readonly weapon?: string }> })
        .skillsById;
      const weapon =
        application.skillId != null && skillsById ? (skillsById.get(application.skillId)?.weapon ?? '') : '';
      return `${targetKey}\0p\0${application.sourceId}\0${application.skillId ?? ''}\0${application.stacks}\0${application.condition}\0${weapon}`;
    }

    if (isIndependentConditionOwner(application) && application.summonOwner) {
      return `${targetKey}\0s\0${application.sourceId}\0${application.skillId ?? ''}\0${application.stacks}\0${application.summonOwner}\0${application.summonKind ?? ''}\0${application.condition}\0${application.independentSummonStrike ? 1 : 0}\0${application.summonInheritsAttributes ? 1 : 0}\0${application.summonUsesOwnBoons ? 1 : 0}\0${application.summonIgnoresBoons ? 1 : 0}\0${application.summonBasePower ?? ''}\0${application.summonBaseConditionDamage ?? ''}`;
    }

    return null;
  };

  /** Sample every owner before any whole-second payout; never retroactively query earlier mutable state. */
  function bufferConditions(ctx: Gw2ResolverRuntime, at: number): void {
    if (conditionBufferedAt != null && at <= conditionBufferedAt) return;

    conditionBufferedAt = at;
    const onGrid = isPulseAt(at);
    const hostileAllowed = ctx.engagement.hostileEffectsAllowed(at);
    const atKey = timeKey(at);
    // Each target needs its own vulnerability and modifier sample within this observation pass.
    const samples = new Map<string, { vulnerabilityStacks: number; modifierValues: Map<object, number | null> }>();
    const sampleForTarget = () => {
      const key = ctx.encounter?.activeTargetKey ?? '';
      let sample = samples.get(key);

      if (!sample) {
        sample = { vulnerabilityStacks: ctx.query.vulnerabilityStacksAt(at, ctx), modifierValues: new Map() };
        samples.set(key, sample);
      }

      return sample;
    };

    // Reuse only within this observation pass; later state changes always get a fresh attribute sample.
    let conditionDamageByBatch: Map<object, number> | undefined;
    // Applications with identical ownership, condition, and no custom metadata share one conditionDamage per pass.
    let conditionDamageByProfile: Map<string, number> | undefined;

    /** Settle one application through this pass, buffering its damage for its owner's whole-second payout. */
    const settleOnTarget = (application: ConditionApplication): void => {
      if (isRemoved(application, at)) return;

      // An application always carries its owner group's canonical condition name.
      const condition = application.condition;
      // Optional trait damage belongs to the accepted application; ordinary conditions use their shared formula.
      const formula = application.conditionDamageFormula;
      const dealsDamage = formula != null || Object.hasOwn(CONDITION_FORMULAS, condition);
      const through = at <= application.naturalExpiresAt ? at : application.naturalExpiresAt;
      const elapsedUs = ctx.encounter
        ? Math.round(
            ctx.encounter.damageableDuration(application.settledThrough, through, application.encounterTargetKey) *
              1_000_000
          )
        : (through === at ? atKey : timeKey(through)) - timeKey(application.settledThrough);

      // Expiry remainders sampled before Combat Start cannot fund a later in-combat payout.
      if (elapsedUs > 0 && hostileAllowed) {
        // Non-damaging conditions still settle and remain queryable; only their zero-damage arithmetic is skipped.
        if (dealsDamage) {
          let profileKey = applicationProfileKeys.get(application);

          if (profileKey === undefined) {
            profileKey = computeConditionDamageProfileKey(ctx, application);
            applicationProfileKeys.set(application, profileKey);
          }

          let conditionDamage = profileKey !== null ? conditionDamageByProfile?.get(profileKey) : undefined;
          let batch: object | undefined;

          if (conditionDamage === undefined && profileKey === null) {
            batch = attributeBatches.get(application);
            conditionDamage = batch ? conditionDamageByBatch?.get(batch) : undefined;
          }

          if (conditionDamage === undefined) {
            conditionDamage = ctx.query.statsAt(at, application, ctx).conditionDamage;

            if (profileKey !== null) {
              conditionDamageByProfile ??= new Map();
              conditionDamageByProfile.set(profileKey, conditionDamage);
            } else if (batch) {
              conditionDamageByBatch ??= new Map();
              conditionDamageByBatch.set(batch, conditionDamage);
            }
          }

          // The first damaging sample of a diagnostic application records its rate and traced multiplier.
          const calculation = application.conditionCalculation;
          const damageContributors: Gw2ModifierContribution[] | undefined =
            calculation && calculation.multiplier == null ? [] : undefined;
          const rate = formula
            ? formula.base + formula.scaling * conditionDamage
            : conditionRate(ctx, condition, conditionDamage);
          const multiplier = ctx.query.conditionMultiplier(
            condition,
            at,
            application,
            ctx,
            sampleForTarget(),
            damageContributors
          );

          if (calculation && damageContributors) {
            calculation.conditionDamage = conditionDamage;
            calculation.rate = rate;
            calculation.multiplier = multiplier;
            calculation.damageContributors = damageContributors;
          }

          // Retain every contribution, including expiry remainders, for one owner/condition rounding at payout.
          const rawDamage = rate * multiplier * (elapsedUs / 1_000_000) * application.stacks;
          application.bufferedRawDamage += rawDamage;
        }

        application.bufferedDurationUs += elapsedUs;
      }

      application.settledThrough = through;
    };

    const settle = (application: ConditionApplication): void => {
      const key = application.encounterTargetKey;

      if (ctx.encounter && key !== undefined) ctx.encounter.withTarget(key, () => settleOnTarget(application));
      else settleOnTarget(application);
    };

    if (onGrid) {
      for (const state of conditionState.values())
        for (const group of state.groups?.values() ?? [])
          for (const application of group.applications) settle(application);
    } else {
      // An off-grid expiry samples only its own tail; other applications retain their regular sampling times.
      // The expiry index names exactly those applications, so the pass visits no other owner.
      for (const application of expiryBuckets.get(timeKey(at))?.applications ?? [])
        if (application.naturalExpiresAt === at) settle(application);
    }

    for (const entry of environmentConditions.values()) {
      if (!onGrid) continue;

      // The sample ending at Combat Start contains no in-combat interval and must not fund a boundary payout.
      if (!ctx.engagement.hostileEffectsAllowed(at, false)) {
        entry.bufferedRate = 0;
        continue;
      }

      const vulnerability = 1 + (sampleForTarget().vulnerabilityStacks || 0) / 100;
      entry.bufferedRate = (entry.bufferedRate ?? 0) + conditionTickDamage(entry.name, 0) * vulnerability;
    }
  }

  function handleConditionBuffer(ctx: Gw2ResolverRuntime, event: Gw2ResolverEvent): void {
    // An earlier expiry can replace a queued pulse sampler; obsolete entries must not sample twice.
    if (event.at !== conditionBufferAt) return;

    conditionBufferAt = undefined;
    bufferConditions(ctx, event.at);
    // Natural expiry stops sampling, while the owner wake retains its buffered remainder until payout.
    scheduleBuffer(ctx, event.at);
  }

  function applyCondition(ctx: Gw2ResolverRuntime, event: SimulationEventBase): ConditionApplication[] {
    // Synchronous reaction applications bypass enqueue, so normalize before querying or inserting live state.
    event = gw2Event(event);

    if (ctx.queue.currentTime != null && event.at < ctx.queue.currentTime) {
      throw new RangeError(`Cannot apply a condition in the past at ${event.at}s from ${String(event.sourceId)}.`);
    }

    const name = ctx.helpers.conditionName(event.condition);
    const queryEvent = event as unknown as Gw2ResolverEvent;
    // Duration is snapshotted at application time. Damage stats and multipliers
    // are queried later at each tick.
    // Diagnostics capture this application's own duration facts; ordinary runs pass no trace.
    const durationTrace: Gw2ConditionDurationTrace | undefined = ctx.damageDiagnostics
      ? { durationContributors: [] }
      : undefined;
    const duration = conditionApplicationDuration(ctx.query, name, queryEvent, ctx, durationTrace);
    const expiresAt = gw2Time(event.at + duration);
    const stacks = Math.max(0, event.stacks || 0);

    if (!Number.isFinite(stacks)) throw new RangeError('Condition stacks must be finite.');

    if (!stacks || !duration) return [];

    // Reserve every stack before inserting state or firing reactions, preserving a fractional final stack.
    const stackCount = Math.ceil(stacks);
    expansionBudget.reserve(stackCount, `condition=${name} source=${event.sourceId}`);
    // Every producer shares per-stack reactions; create applications directly without an intermediate packet array.
    // Preserve fractional weight on the final stack and dispatch before inserting the next one.
    const applications: ConditionApplication[] = [];
    // A cache pays only when at least two equal-weight siblings can reuse the sample.
    const attributeBatch = stacks >= 2 ? {} : undefined;
    const state = ensureConditionState(name);
    const groups = (state.groups ??= new Map());
    const applicationName = event.name || `${event.skillName || event.sourceId || 'Condition'} - ${name}`;
    // Shared owners depend only on packet ownership, so resolve them once. Isolated owners are each stack's own
    // application and must stay separate, so those are resolved per stack below.
    const packetOwner = conditionDamageOwner(event as ConditionApplication);
    const baseDurationValue = durationTrace ? Math.max(0, event.duration || 0) : 0;
    let cachedProfileKey: string | null | undefined;
    for (let index = 0; index < stackCount; index += 1) {
      const encounterTargetKey = ctx.encounter ? ctx.encounter.activeTargetKey : undefined;
      const application: MutablePacket<ConditionApplication> = {
        ...event,
        // Split stacks retain the emission identity, so reports can count the activation once.
        sourceId: event.sourceId,
        name: applicationName,
        condition: name,
        stacks: Math.min(1, stacks - index),
        effectiveDuration: duration,
        // Keep the natural lifetime while executing; result finalization clips only the presentation fields.
        activeDuration: duration,
        expiresAt,
        naturalExpiresAt: expiresAt,
        settledThrough: event.at,
        bufferedRawDamage: 0,
        bufferedDurationUs: 0,
        damage: 0,
        damageTicks: []
      } as ConditionApplication;

      if (encounterTargetKey !== undefined) application.encounterTargetKey = encounterTargetKey;

      if (durationTrace)
        application.conditionCalculation = {
          baseDuration: baseDurationValue,
          baseDurationMultiplier: durationTrace.baseDurationMultiplier ?? 1,
          durationMultiplier: durationTrace.durationMultiplier ?? 1,
          durationContributors: durationTrace.durationContributors
        };

      // Fractional final stacks keep their own weight in the profile key; only unit stacks reuse the loop's cached key.
      const profileKey =
        application.stacks === 1
          ? cachedProfileKey === undefined || ctx.encounter
            ? (cachedProfileKey = computeConditionDamageProfileKey(ctx, application))
            : cachedProfileKey
          : computeConditionDamageProfileKey(ctx, application);

      applicationProfileKeys.set(application, profileKey);

      if (attributeBatch && application.stacks === 1) attributeBatches.set(application, attributeBatch);

      ctx.resolvedPackets.record(application);

      // Queries and queued damage share the accepted application, including its natural expiry and retirement.
      state.stacks.push(application);
      // Accepted applications invalidate report windows without involving later damage settlement.
      reviseEffectState(state);
      const baseOwner = typeof packetOwner === 'string' ? packetOwner : conditionDamageOwner(application);
      const owner =
        encounterTargetKey !== undefined && typeof baseOwner === 'string'
          ? JSON.stringify([baseOwner, encounterTargetKey])
          : baseOwner;
      let group = groups.get(owner);

      if (group) {
        pruneGroup(group, event.at);

        if (!group.applications.length) {
          scheduleGroup(ctx, group);
          group = undefined;
        }
      }

      if (!group) {
        // New applications join the first-damage clock, even after the target had no active conditions.
        group = {
          handle: {},
          owner,
          condition: name,
          nextPulseAt: nextPulseAt(event.at),
          wakeToken: 0,
          wakeAt: null,
          applications: []
        };
        groupHandles.set(group.handle, group);
        groups.set(owner, group);
      }

      group.applications.push(application);
      indexExpiry(application);
      scheduleBuffer(ctx, event.at, expiresAt);
      scheduleGroup(ctx, group);

      reactions.dispatch('condition.applied', ctx, application, {
        application,
        conditionStackIndex: index + 1,
        activeConditionStackCount
      });
      applications.push(application);
    }

    return applications;
  }

  /** Round the complete owner/condition packet once, then attribute integer shares without changing its total. */
  function handleConditionTick(ctx: Gw2ResolverRuntime, event: Gw2ConditionWorkEvent): Gw2ConditionTickResult | null {
    const group = event.conditionGroup ? groupHandles.get(event.conditionGroup) : undefined;

    if (!group || event.wakeToken !== group.wakeToken || group.wakeAt == null) return null;

    group.wakeAt = null;
    bufferConditions(ctx, event.at);
    pruneGroup(group, event.at);
    group.nextPulseAt = gw2Time(event.at + 1);
    const canDamage = ctx.engagement.hostileEffectsAllowed(event.at);
    const contributions = [];
    for (const application of group.applications) {
      const fraction = application.bufferedDurationUs / 1_000_000;
      const rawDamage = application.bufferedRawDamage;
      application.bufferedRawDamage = 0;
      application.bufferedDurationUs = 0;

      // Precombat packets are discarded; payout never resamples stats or invents a catch-up hit.
      if (!canDamage || fraction <= 0) continue;

      const stackSeconds = application.stacks * fraction;
      contributions.push({ application, fraction, stackSeconds, rawDamage, damage: Math.floor(rawDamage) });
    }

    const rawTotal = contributions.reduce((total, contribution) => total + contribution.rawDamage, 0);
    const rounded = roundHalfToEven(rawTotal);
    const damage = ctx.settlePlayerDamage(event, rounded, group.applications[0]?.encounterTargetKey);

    // Attribute only accepted damage, preserving the existing largest-remainder rounding contract.
    if (damage < rounded && rawTotal > 0)
      for (const contribution of contributions) {
        contribution.rawDamage *= damage / rawTotal;
        contribution.damage = Math.floor(contribution.rawDamage);
      }

    const remainder = damage - contributions.reduce((total, contribution) => total + contribution.damage, 0);

    if (remainder > 0) {
      // Largest fractional remainders receive the remaining points; stable application order resolves ties.
      const ranked = [...contributions].sort((a, b) => b.rawDamage - b.damage - (a.rawDamage - a.damage));
      for (let index = 0; index < remainder; index += 1) ranked[index].damage += 1;
    }

    for (const contribution of contributions) {
      const { application, fraction, damage: share } = contribution;
      application.damage += share;

      // Tick history belongs to retained applications; unowned measurement packets keep only their damage totals.
      ctx.resolvedPackets.recordConditionTick(application, event.at, share, fraction);

      ctx.damageRecorder?.recordDamage({
        name: application.name,
        damage: share,
        component: 'conditionDamage',
        hits: 0,
        source: application,
        didCrit: null
      });
    }

    if (contributions.length) {
      // Observe complete accepted groups, including zero damage with contributing stack time.
      ctx.damageRecorder?.recordConditionSettlement({
        name: group.condition,
        damage,
        stackSeconds: contributions.reduce((total, contribution) => total + contribution.stackSeconds, 0)
      });
    }

    pruneGroup(group, event.at);
    scheduleGroup(ctx, group);
    return contributions.length ? { condition: group.condition, damage, contributions } : null;
  }

  /** Applies only the condition's base formula and target Vulnerability, never player-owned outgoing effects. */
  function handleEnvironmentConditionTick(ctx: Gw2ResolverRuntime, event: Gw2ResolverEvent): void {
    // Provisional environment wakes become inert when first damage shifts the clock.
    if (!isPulseAt(event.at)) return;

    const condition = ctx.helpers.conditionName(event.condition);
    const stacks = Math.max(0, event.stacks || 0);
    const entry = environmentConditions.get(condition);

    if (!entry || !(stacks > 0)) return;

    environmentWakes.delete(condition);
    // Each paid or gated pulse advances only its own successor; other conditions retain stable insertion order.
    const next = nextPulseAt(event.at);

    if (ctx.horizon == null || next <= ctx.horizon) {
      environmentWakes.set(condition, ctx.queue.enqueue({ ...event, at: next }));
    }

    bufferConditions(ctx, event.at);
    const damage = roundHalfToEven((entry.bufferedRate ?? 0) * stacks);
    entry.bufferedRate = 0;

    if (!(damage > 0)) return;

    ctx.environmentDamage += damage;
    // Ambient damage can cross a checkpoint without starting the player's damage clock.
    ctx.healthCheckpointRecorder?.observe(event.at, ctx.totals.strike + ctx.totals.condition, ctx.environmentDamage);
    // Environment reporting never starts the player damage clock or owns scheduling state.
    ctx.damageRecorder?.recordEnvironmentDamage({ name: condition, at: event.at, damage });
  }

  return Object.freeze({
    nextPulseAt,
    state: conditionState,
    retireCompanionConditions,
    activeConditionStackCount,
    applyCondition,
    handleConditionTick,
    handleConditionBuffer,
    startDamageClock,
    initializeClock,
    handleEnvironmentConditionTick
  });
}

/** Shared fields keep accepted lifetimes and damage observations consistent with internal records. */
interface ConditionApplicationFields {
  readonly name: string;
  readonly condition: string;
  readonly stacks: number;
  readonly effectiveDuration: number;
  readonly encounterTargetKey?: string;
  readonly activeDuration: number;
  readonly expiresAt: number;
  readonly naturalExpiresAt: number;
  removedAt?: number;
  damage: number;
  /** Present only in diagnostic runs. */
  conditionCalculation?: Gw2ConditionCalculation;
  readonly damageTicks: ConditionDamageTick[];
}

/** Queries and reactions observe the same accepted records that resolution updates. */
export type Gw2ResolvedConditionApplication = Gw2ResolverEvent &
  Readonly<Omit<ConditionApplicationFields, 'conditionCalculation' | 'damageTicks'>> & {
    readonly conditionCalculation?: Readonly<NonNullable<ConditionApplicationFields['conditionCalculation']>>;
    readonly damageTicks: readonly ConditionDamageTick[];
  };

/** Stable state identity lets observations cache lifetimes until the condition module revises them. */
export interface Gw2ResolverConditionState extends Gw2RuntimeConditionEntry {
  readonly stacks: readonly Gw2ResolvedConditionApplication[];
}

/** Mutable application and payout records stay inside condition resolution. */
type ConditionApplication = Gw2ResolverEvent &
  ConditionApplicationFields & {
    settledThrough: number;
    bufferedRawDamage: number;
    bufferedDurationUs: number;
  };

interface ConditionState {
  stacks: ConditionApplication[];
  groups?: Map<string | ConditionApplication, Gw2ResolverConditionGroup>;
}

/** Owner clocks reference canonical applications so removal and reporting share the same lifetime. */
interface Gw2ResolverConditionGroup {
  readonly handle: object;
  readonly owner: string | ConditionApplication;
  readonly condition: string;
  nextPulseAt: number;
  wakeToken: number;
  wakeAt: number | null;
  applications: ConditionApplication[];
}

/** Every application sharing one natural expiry instant, ordered in the sampler's heap by its microsecond key. */
interface Gw2ConditionExpiryBucket {
  readonly at: number;
  readonly key: number;
  readonly applications: ConditionApplication[];
}

/** Retains each application's exposure and damage for packet rounding and attribution. */
interface Gw2ConditionTickContribution {
  readonly application: Gw2ResolvedConditionApplication;
  readonly damage: number;
  readonly rawDamage: number;
  readonly fraction: number;
  readonly stackSeconds: number;
}

/** An atomic owner packet rounds once and retains each application's raw contribution and allocated integer share. */
interface Gw2ConditionTickResult {
  readonly condition: string;
  readonly damage: number;
  readonly contributions: readonly Gw2ConditionTickContribution[];
}

export interface Gw2ConditionResolution {
  /** Non-condition damage over time shares the target's payout phase. */
  nextPulseAt(after: number): number;
  readonly state: ReadonlyMap<string, Gw2ResolverConditionState>;
  retireCompanionConditions(companionId: string, at: number): void;
  activeConditionStackCount(context: Gw2ResolverRuntime, name: string, at: number): number;
  applyCondition(context: Gw2ResolverRuntime, event: SimulationEventBase): readonly Gw2ResolvedConditionApplication[];
  handleConditionTick(context: Gw2ResolverRuntime, event: Gw2ConditionWorkEvent): Gw2ConditionTickResult | null;
  handleConditionBuffer(context: Gw2ResolverRuntime, event: Gw2ResolverEvent): void;
  initializeClock(context: Gw2ResolverRuntime, at: number): void;
  startDamageClock(context: Gw2ResolverRuntime, source: 'strike' | 'condition'): void;
  handleEnvironmentConditionTick(context: Gw2ResolverRuntime, event: Gw2ResolverEvent): void;
}

/** Resolver-private references never belong to the persisted or worker event payload contract. */
export interface Gw2ConditionWork {
  readonly conditionGroup?: object;
  readonly wakeToken?: number;
}

/** Permanent target conditions retain only the live data used for buffering and shared-clock scheduling. */
interface Gw2EnvironmentConditionState {
  readonly name: string;
  readonly stacks: number;
  bufferedRate?: number;
}
