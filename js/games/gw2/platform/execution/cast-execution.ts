import type { CastCommand } from '#gw2/platform/builds/rotation.js';
import { gw2CooldownReadyAt } from '#gw2/platform/combat/action-tick.js';
import { gw2Time } from '#gw2/platform/combat/clock.js';
import { gw2BaseRecharge } from '#gw2/platform/combat/recharge.js';
import { ACTOR, BOON } from '#gw2/platform/constants.js';
import { applySkillSideEffects } from '#gw2/platform/effects/action-dispatch.js';
import { relicWeaponSwapRechargeReduction } from '#gw2/platform/equipment/relics/catalog.js';
import {
  dropSharedFieryGreatsword,
  sharedBundleAvailability,
  sharedFieryGreatsword
} from '#gw2/platform/equipment/rotation-grants.js';
import { isGw2WeaponSkillEquipped } from '#gw2/platform/equipment/weapons/skill-matcher.js';
import type { SimulationEvent } from '#gw2/platform/events/events.js';
import { assertSimulationEvent, type SimulationEventBase } from '#gw2/platform/events/events.js';
import type { AvailabilityResult } from '#gw2/platform/execution/availability.js';
import type { CastControl, RuntimeCast } from '#gw2/platform/execution/cast-contracts.js';
import { emitCastEffects } from '#gw2/platform/execution/cast-effect-delivery.js';
import {
  cancelledBeforeEffectCommit,
  cancelledBeforeInterruptCommit,
  interruptCommitCutoffs,
  selectSkillEffects
} from '#gw2/platform/execution/cast-effects.js';
import {
  castLaneEnd,
  castWasInterrupted,
  skillTaskAt,
  summonQuicknessCastTimeMs
} from '#gw2/platform/execution/cast-timing.js';
import { resolveInputControl } from '#gw2/platform/execution/input-controls.js';
import { lockTransitionInput } from '#gw2/platform/execution/transition-lockouts.js';
import { createCastDetailContext } from '#gw2/platform/profession-definition/runtime-context.js';
import type { RuntimeProfession } from '#gw2/platform/profession-definition/runtime-contract.js';
import type { RuntimeExecution } from '#gw2/platform/simulation/run-contract.js';
import type { Gw2Runtime } from '#gw2/platform/simulation/runtime-state.js';
import type { RuntimeWork, WorkInput } from '#gw2/platform/simulation/work-contract.js';
import { activationInputKind } from '#gw2/platform/skills/autoattack-chain-index.js';
import { SHARED_SKILL_IDS } from '#gw2/platform/skills/shared-actions.js';
import type { Skill, SkillId } from '#gw2/platform/skills/types.js';

interface CastExecutionHost {
  readonly makeWork: (input: WorkInput<RuntimeWork>) => RuntimeWork;
  enqueueWork(work: RuntimeWork): void;
  recordAction(id: string, event: SimulationEvent): void;
  withCause<R>(cause: SimulationEvent | null, run: () => R): R;
  captureEffects(): void;
}

/** Reservations are allocated once per accepted cast and retained until its one completion consumes them. */
function createCastReservations<T extends object>() {
  const reservations = new Map<string, T & { id: string }>();
  let sequence = 0;
  return {
    reserve(details: T): T & { id: string } {
      const reservation = { ...details, id: `cast:${++sequence}` };
      reservations.set(reservation.id, reservation);
      return reservation;
    },
    get: (id: string) => reservations.get(id),
    delete: (id: string) => reservations.delete(id)
  };
}

/** Completion starts this recharge unless the cast failed, spends ammunition, or leaves recharge to another owner. */
function startsRechargeOnCompletion(cast: RuntimeCast): boolean {
  return !cast.usesAmmo && !cast.cancelledBeforeCommit && cast.rechargeWork > 0 && cast.skill.rechargeOwner == null;
}

/** One service reserves, admits, and completes casts. Isolated evaluation skips readiness checks. */
export function createCastExecution<T extends object>(
  runtime: Gw2Runtime<T>,
  profession: RuntimeProfession<T>,
  execution: RuntimeExecution<T>,
  host: CastExecutionHost
) {
  const { config, query, cursor, cooldownController } = runtime;
  const castDetailContext = createCastDetailContext(() => runtime.profession);
  const inFlight = new Map<SkillId, Set<string>>();
  const lockouts = new Map<string, number>();
  const reservations = createCastReservations<Omit<RuntimeCast, 'id'> & { firstStrikeAt: number }>();
  /** Authored skill tasks become live work at their deadlines; cast-scaled offsets follow the reserved duration. */
  function scheduleSkillTasks(cast: RuntimeCast): void {
    for (const taskDefinition of cast.skill.tasks ?? [])
      runtime.scheduleForCast(taskDefinition.type, skillTaskAt(cast, taskDefinition, runtime.time), cast, {
        taskDefinition
      });
  }

  /** Settle the accepted reservation once, preserving commitment before completion observers. */
  function complete(reservationId: string): void {
    const cast = reservations.get(reservationId);

    if (!cast) throw new Error('Cast completion lost its reservation.');

    inFlight.get(cast.skill.id)?.delete(cast.id);

    if (!inFlight.get(cast.skill.id)?.size) inFlight.delete(cast.skill.id);

    if (cast.usesAmmo && !cast.cancelledBeforeCommit) {
      cooldownController.spendAmmo(cast.skill, cast.rechargeStart, cast.rechargeWork);
      const lockoutStart = gw2Time(cast.rechargeStart + (cast.skill.ammoLockoutOffsetMs ?? 0) / 1000);
      cooldownController.setAmmoLockout(cast.skill, cast.ammoLockoutWork, lockoutStart);
    } else if (startsRechargeOnCompletion(cast))
      cooldownController.startRecharge(cast.skill, cast.rechargeStart, cast.rechargeWork, cast.rechargeCompanionId);

    const cancelled = cast.cancelledBeforeCommit;

    const dropsSharedBundle =
      cast.skill.id === SHARED_SKILL_IDS.SWAP_WEAPONS &&
      sharedFieryGreatsword(runtime.liveEffects.queries, runtime.time);

    if (dropsSharedBundle && !castWasInterrupted(cast)) dropSharedFieryGreatsword(runtime);

    // Ordinary swaps commit one actual set transition before completion hooks and queued equipment reactions.
    if (!dropsSharedBundle && cast.skill.inputCategory === 'weapon-swap' && !castWasInterrupted(cast)) {
      const weaponSwapFromSet = runtime.activeWeaponSet;
      runtime.activeWeaponSet = runtime.activeWeaponSet === 1 ? 2 : 1;
      runtime.autoattackController.reset();
      runtime.effects.emit({
        kind: 'packet',
        event: {
          type: 'weapon_set',
          at: runtime.time,
          source: profession.id,
          sourceId: cast.skill.id,
          actorType: ACTOR.PLAYER,
          skillId: cast.skill.id,
          skillName: cast.skill.name,
          activationId: cast.id,
          weaponSet: runtime.activeWeaponSet,
          // Equipment procs resolve later, after completion observers have already seen the new set.
          weaponSwapFromSet
        }
      });
      lockTransitionInput(runtime, 'weaponSwapMs', cast.skill);
    }

    const strikeReached = cast.firstStrikeAt <= runtime.time;
    const committed =
      !cancelled && (cast.skill.interruptMode !== 'per-packet' || !castWasInterrupted(cast) || strikeReached);
    const interrupts = !cancelled && !cast.skill.independentCast && cast.fullEnd > cast.start && strikeReached;
    const transition = runtime.autoattackController.advance(
      cast.skill,
      committed,
      interrupts,
      profession.autoattackChainOverrides,
      cast.command.resetAutoattackChain
    );
    profession.onAutoattackChainTransition?.(runtime.mechanics, cast, transition);

    if (cast.skill.cost?.spendOn === 'castCommit' && !cast.cancelledBeforeCommit)
      execution.spendCost?.(runtime, cast.skill);

    // One successful-cast phase owns rewards and tasks; cancelled attempts only release profession state.
    if (cast.cancelledBeforeCommit) profession.onCastCancel?.(runtime.mechanics, cast);
    else {
      applySkillSideEffects(runtime.mechanics, cast, 'castCommit', profession.sideEffectHandlers);
      profession.onCastCommit?.(runtime.mechanics, cast);
      scheduleSkillTasks(cast);
    }

    const completion = assertSimulationEvent({
      type: 'action',
      at: runtime.time,
      source: profession.id,
      sourceId: cast.skill.id,
      actorType: ACTOR.PLAYER,
      skillId: cast.skill.id,
      skillName: cast.skill.name,
      skillType: cast.skill.type,
      activationId: cast.id,
      offTarget: cast.command.offTarget,
      cancelled: cast.cancelledBeforeCommit,
      // Preparation relics follow authored command order even when hostile eligibility includes the marker timestamp.
      precombat: !runtime.engagement.preparationComplete(runtime.time)
    });
    execution.castCompleted?.(runtime, completion);

    // A completed self-stun spends one Stability stack before applying a stun; cancelled casts do neither.
    if (Number(cast.skill.selfStunMs) > 0 && !cast.cancelledBeforeCommit) {
      const blocked = runtime.combat.consumeBoonStack(BOON.STABILITY, runtime.time);

      if (!blocked && !config.boons?.stability)
        cursor.selfStunUntil = Math.max(
          cursor.selfStunUntil,
          gw2Time(runtime.time + Number(cast.skill.selfStunMs) / 1000)
        );
    }

    reservations.delete(cast.id);
  }

  function reject(reason: string): void {
    const command = cursor.command;
    const name =
      command?.type === 'cast'
        ? (profession.catalog.skillsById.get(command.skillId)?.name ?? String(command.skillId))
        : (command?.type ?? 'command');
    // Carry the rejection time and authored input through scores and worker results, including repeated failures.
    runtime.warnings.push({
      message: `${name}: ${reason}`,
      at: runtime.time,
      ...(cursor.index >= 0 ? { rotationIndex: cursor.index } : {})
    });

    if (runtime.output !== 'score')
      runtime.steps.push({
        rotationCommandIndex: cursor.index,
        skillName: name,
        ...(command?.type === 'cast' ? { skillId: command.skillId } : {}),
        start: runtime.time * 1000,
        end: runtime.time * 1000,
        invalid: true,
        invalidReason: reason
      });

    cursor.consume();
  }

  /** Swap recharge uses the actual combat state and the selected relic before work is reserved. */
  function rechargeWorkFor(skill: Skill, baseWork = gw2BaseRecharge(skill)): number {
    if (skill.id === SHARED_SKILL_IDS.SWAP_WEAPONS && sharedFieryGreatsword(runtime.liveEffects.queries, runtime.time))
      return 0;

    const work = profession.rechargeWork?.(runtime.mechanicQueries, skill, baseWork) ?? baseWork;
    return skill.inputCategory === 'weapon-swap'
      ? runtime.engagement.active
        ? Math.max(0, work - relicWeaponSwapRechargeReduction(config.relic))
        : 0
      : work;
  }

  /** Enqueue basic authored packets at acceptance; only dispatch can change combat state. */
  function acceptCast(skill: Skill, command: CastCommand, grantPriority?: number): void {
    const start = runtime.time;
    // Resolve before recharge reservations or cast effects can mutate the active bar.
    const manualInput = runtime.output === 'detailed' && activationInputKind(skill) === 'manual';
    const professionInput = manualInput
      ? profession.resolveInputControl?.(runtime.mechanicQueries, skill, command)
      : null;
    const inputControl =
      professionInput === undefined
        ? resolveInputControl(profession.catalog, skill, command, config.skillInputBars)
        : professionInput;
    const baseDurationMs =
      skill.independentCast && (config.boons?.quickness || query.timeline.buffStacksAt(BOON.QUICKNESS, start, 0, 1) > 0)
        ? summonQuicknessCastTimeMs(skill)
        : (skill.castTimeMs ?? 0);
    // Capture profession timing once so completion, interruption, and cast-relative packets share the reservation.
    const durationMs = profession.castDurationMs?.(runtime.mechanicQueries, skill, baseDurationMs) ?? baseDurationMs;

    if (!Number.isFinite(durationMs) || durationMs < 0)
      throw new RangeError('Cast duration must be finite and non-negative.');

    // Cast reservations and effect packets finish on the same GW2 tick grid.
    const fullEnd = gw2CooldownReadyAt(start + durationMs / 1000);
    // Authored overrides replace the skill's default interruption; both occupy the same reservation and lane.
    const interruptAfterMs = command.interruptAfterMs ?? skill.defaultInterruptMs;
    const effectiveEnd =
      interruptAfterMs == null ? fullEnd : Math.min(fullEnd, gw2CooldownReadyAt(start + interruptAfterMs / 1000));
    const cancelled = cancelledBeforeInterruptCommit(skill, start, fullEnd, effectiveEnd);
    const interrupted = castWasInterrupted({ fullEnd, effectiveEnd });
    // Record missing commit data on the action so reports can classify it without matching timeline labels.
    const missingInterruptCommit =
      interrupted && skill.interruptMode !== 'per-packet' && interruptCommitCutoffs(skill).length === 0;
    const baseWork = rechargeWorkFor(skill);
    // A cast cut before it commits does nothing, so it neither recharges nor spends one-shot recharge benefits.
    const rechargeWork = cancelled ? 0 : (profession.reserveRecharge?.(runtime.mechanics, skill, baseWork) ?? baseWork);
    const usesAmmo = cooldownController.ensureAmmo(skill);
    const rechargeOffset = (skill.rechargeOffsetMs ?? 0) / 1000;
    // Reserve the selected skill's declarative recharge anchor once so completion uses the accepted value.
    // Early recharge follows the effective cast end, including interruptions.
    let rechargeStart =
      start +
      (skill.rechargeAnchor === 'castStart' ? 0 : effectiveEnd - start) * (skill.rechargeProgress ?? 1) +
      (skill.rechargeAnchor === 'beforeCastEnd' ? -rechargeOffset : rechargeOffset);

    // A long aftercast can overlap recharge. An earlier interrupt still starts recharge at the cut.
    if (skill.rechargeStartLimitMs != null) {
      rechargeStart = Math.min(rechargeStart, start + skill.rechargeStartLimitMs / 1000);
    }

    if (!Number.isFinite(rechargeStart)) throw new RangeError('Recharge start must be finite.');

    const cast = reservations.reserve({
      firstStrikeAt: Infinity,
      skill,
      command,
      start,
      fullEnd,
      effectiveEnd,
      laneEnd: castLaneEnd(skill, { start, fullEnd, effectiveEnd, cancelledBeforeCommit: cancelled }),
      rechargeStart: gw2Time(Math.max(start, rechargeStart)),
      // Reserve one-shot recharge entitlements at acceptance, querying only the current live instant.
      rechargeWork,
      rechargeCompanionId: profession.rechargeCompanionId?.(runtime.mechanicQueries, skill),
      // Persistent recharge modifiers also govern the gap between charges; one-shot entitlements do not.
      ammoLockoutWork:
        usesAmmo && Number(skill.ammoCastLockout) > 0 ? rechargeWorkFor(skill, Number(skill.ammoCastLockout)) : 0,
      usesAmmo,
      cancelledBeforeCommit: cancelled
    });

    if (inputControl)
      runtime.inputActions.push({
        ...inputControl,
        activationId: cast.id,
        rotationIndex: cursor.index,
        at: start,
        order: runtime.inputActions.length,
        skillId: skill.id
      });

    if (!inFlight.has(skill.id)) inFlight.set(skill.id, new Set());

    inFlight.get(skill.id)!.add(cast.id);
    for (const lockout of skill.lockouts ?? [])
      lockouts.set(
        lockout.group,
        // Lockout readiness must use the same rounded clock as the command wake.
        Math.max(lockouts.get(lockout.group) ?? 0, gw2Time(start + lockout.durationMs / 1000))
      );
    const detail = profession.castDetail?.(castDetailContext, cast);

    if (runtime.output !== 'score')
      runtime.steps.push({
        rotationCommandIndex: cursor.index,
        skillName: skill.name,
        skillId: skill.id,
        start: Math.round(start * 1000),
        end: Math.round(effectiveEnd * 1000),
        activationId: cast.id,
        fullCastMs: Math.round((fullEnd - start) * 1000),
        interrupted,
        ...(cast.laneEnd > effectiveEnd ? { castLockoutEnd: Math.round(cast.laneEnd * 1000) } : {}),
        ...(cancelled ? { cancelledBeforeCommit: true } : {}),
        ...(missingInterruptCommit ? { missingInterruptCommit: true } : {}),
        ...(detail == null ? {} : { detail })
      });

    cursor.acceptCast(skill, command, start, effectiveEnd, cast.laneEnd);
    const attribution = {
      source: profession.id,
      sourceId: skill.id,
      actorType: ACTOR.PLAYER,
      skillId: skill.id,
      skillName: skill.name
    };

    if (!Number.isFinite(cast.rechargeWork) || cast.rechargeWork < 0)
      throw new RangeError('Reserved recharge work must be finite and non-negative.');

    // Select fields from current acceptance state once; their registrations still execute on the common queue.
    const comboFields =
      profession.modifyComboFields?.(runtime.mechanicQueries, cast, skill.comboFields) ?? skill.comboFields;
    const action = runtime.effects.emit({
      receipt: true,
      kind: 'packet',
      event: {
        ...attribution,
        activationId: cast.id,
        type: 'action',
        at: start,
        ...(grantPriority == null ? {} : { priority: grantPriority }),
        name: skill.name,
        skillType: skill.type,
        offTarget: command.offTarget,
        interrupted,
        evades: skill.evades,
        fullEndsAt: fullEnd,
        endsAt: effectiveEnd,
        ...(missingInterruptCommit ? { missingInterruptCommit: true } : {}),
        // Queued mechanic windows can extend through a retained animation lockout, independently of packet completion.
        castLockoutEndsAt: cast.laneEnd,
        ...(detail == null ? {} : { detail }),
        ...(comboFields ? { comboFields } : {}),
        cancelled
      }
    });
    host.recordAction(cast.id, action);
    // Acceptance work runs for the cast: its own packets keep their activation, other effects become its reactions.
    host.withCause(action, () => acceptCastWork(cast, action, attribution, interrupted, grantPriority));
    host.captureEffects();
  }

  /** Reserves completion, pays acceptance costs, and enqueues the cast's authored packets. */
  function acceptCastWork(
    cast: RuntimeCast,
    action: SimulationEvent,
    attribution: Pick<SimulationEventBase, 'source' | 'sourceId' | 'actorType' | 'skillId' | 'skillName'>,
    interrupted: boolean,
    grantPriority?: number
  ): void {
    const { skill, start, fullEnd, effectiveEnd } = cast;
    host.enqueueWork(
      host.makeWork({
        type: 'runtime.complete',
        at: effectiveEnd,
        priority: -100,
        payload: { reservationId: cast.id },
        activationId: cast.id,
        causalOrder: action.eventOrder
      })
    );

    // A declared cost is paid on acceptance unless it requires successful completion.
    if (skill.cost && skill.cost.spendOn !== 'castCommit') execution.spendCost?.(runtime, skill);

    profession.onCastStart?.(runtime.mechanics, cast);
    applySkillSideEffects(runtime.mechanics, cast, 'castStart', profession.sideEffectHandlers);
    // Custom skill owners select their packets once; scheduled effects still apply through the common live queue.
    const selectedEffects = selectSkillEffects(runtime.mechanics, cast);
    const effects = profession.modifyEffects?.(runtime.mechanics, cast, selectedEffects) ?? selectedEffects;
    emitCastEffects(runtime.mechanics, cast, effects, (effect) => {
      const perPacket = skill.interruptMode === 'per-packet';

      if (interrupted && !perPacket && cancelledBeforeEffectCommit(skill, effect, start, fullEnd, effectiveEnd))
        return null;

      return {
        profile: skill,
        // Delivery owns activation identity so authored child strikes can share a separate roll per source.
        cast: { independentSourceStrike: effect.type === 'strike' && effect.independentSourceStrike === true },
        attribution: {
          ...attribution,
          source: effect.source || profession.id,
          sourceId: effect.sourceId ?? skill.id,
          actorType: effect.actorType || ACTOR.PLAYER,
          // Derived effects retain the declared gameplay owner independently of their display actor.
          ...(effect.ownerActorType ? { ownerActorType: effect.ownerActorType } : {})
        },
        skillWeaponFallback: ['Heal', 'Utility', 'Elite'].includes(skill.type ?? '') ? 'Unequipped' : '',
        transform(event) {
          // Compare on the same clock as the reservation; raw addition can place an equal-time impact just beyond it.
          if (interrupted && (perPacket || !effect.persistsAfterInterrupt) && gw2Time(event.at) > effectiveEnd)
            return null;

          return {
            ...event,
            // Injected trait procs retain their owner without marking the host skill's native effects.
            ...(effect.proc && effect.source === 'Trait' ? { traitId: effect.sourceId } : {}),
            // Authored boons settle before sibling impacts, preserving the owning activation's queue position.
            ...(event.type === 'buff' ? { causalOrder: action.eventOrder } : {}),
            // Only this activation's immediate declared grants overtake the pending strike.
            ...(grantPriority != null && event.type === 'buff' && event.at === runtime.time
              ? { priority: grantPriority }
              : {})
          };
        }
      };
    });
  }

  function evaluateReadiness(skill: Skill, command: CastCommand): AvailabilityResult {
    const shared = sharedBundleAvailability(runtime, skill);

    if (shared && !shared.ready) return shared;

    if (shared?.ready && skill.id === SHARED_SKILL_IDS.SWAP_WEAPONS) return shared;

    if (
      !isGw2WeaponSkillEquipped(
        { config, weaponSet: runtime.activeWeaponSet, state: runtime, catalog: profession.catalog },
        skill,
        profession.weaponSkillMatchesSet
      )
    ) {
      return {
        ready: false,
        retryAt: null,
        code: 'equipment',
        reason: `${skill.name} is unavailable - its required weapon is not equipped.`
      };
    }

    // A wrong chain command is invalid now; waiting for recharge must not let its flip expire into validity.
    const chainAvailability = runtime.autoattackController.availability(skill);

    if (!chainAvailability.ready) {
      return chainAvailability;
    }

    cooldownController.refresh(runtime.time);
    const ammo = cooldownController.refreshAmmo(skill, runtime.time);
    const nextCommandAt = Math.max(
      runtime.time,
      skill.usableWhileRecharging && !(ammo && ammo.charges <= 0)
        ? 0
        : gw2CooldownReadyAt(cooldownController.readyAt(skill.id) ?? 0),
      ...[...(skill.independentCastCanOverlap ? [] : (inFlight.get(skill.id) ?? []))].map(
        (id) => reservations.get(id)!.effectiveEnd
      ),
      ...(skill.lockouts ?? []).map((lockout) => lockouts.get(lockout.group) ?? 0)
    );

    if (nextCommandAt > runtime.time)
      return { ready: false, retryAt: nextCommandAt, code: 'recharge', reason: 'Waiting for cast readiness.' };

    return shared ?? profession.availability?.(runtime.mechanicQueries, skill, command) ?? { ready: true };
  }

  /**
   * Applies the readiness gates except recharge. A permanent denial means another bar holds the skill: the other weapon
   * set, a held bundle, or a profession form such as a kit or shroud. A waitable denial, such as a missing resource,
   * leaves the skill on the current bar.
   */
  function skillOnBar(skill: Skill): boolean {
    const shared = sharedBundleAvailability(runtime, skill);

    if (shared && !shared.ready) return shared.retryAt !== null;

    if (
      !isGw2WeaponSkillEquipped(
        { config, weaponSet: runtime.activeWeaponSet, state: runtime, catalog: profession.catalog },
        skill,
        profession.weaponSkillMatchesSet
      )
    )
      return false;

    const chain = runtime.autoattackController.availability(skill);

    if (!chain.ready && chain.retryAt === null) return false;

    if (shared) return true;

    const verdict = profession.availability?.(runtime.mechanicQueries, skill, { type: 'cast', skillId: skill.id });
    return !verdict || verdict.ready || verdict.retryAt !== null;
  }

  return {
    skillOnBar,
    acceptCast,
    complete,
    reject,
    rechargeWorkFor,
    evaluateReadiness,
    /** Planning can stop while a companion command runs, so report the recharge that command will start. */
    pendingRecharges(): ReadonlyMap<SkillId, number> {
      const readyAt = new Map<SkillId, number>();
      for (const ids of inFlight.values()) {
        for (const id of ids) {
          const cast = reservations.get(id)!;

          if (!startsRechargeOnCompletion(cast)) continue;

          readyAt.set(
            cast.skill.id,
            cooldownController.project(cast.skill, {
              workAnchorAt: cast.rechargeStart,
              work: cast.rechargeWork,
              ...(cast.rechargeCompanionId == null ? {} : { companionId: cast.rechargeCompanionId })
            })
          );
        }
      }

      return readyAt;
    },
    control: Object.freeze({
      currentLaneEnd: () => cursor.endTime(),
      lockInputUntil: (at: number) => {
        runtime.inputReadyAt = Math.max(runtime.inputReadyAt, at);
      },
      pendingChargeRelease: () => cursor.pendingChargeRelease(),
      hasInFlight: (skillId: SkillId) => Boolean(inFlight.get(skillId)?.size),
      inFlightSkillIds: () => inFlight.keys(),
      setLockout: (group: string, at: number) => {
        lockouts.set(group, gw2Time(at));
      },
      clearLockout: (group: string) => {
        lockouts.delete(group);
      }
    }) satisfies CastControl,
    /** Only accepted player impacts inform per-packet cast commitment. */
    observePacket(packet: SimulationEvent) {
      const cast = packet.activationId == null ? undefined : reservations.get(packet.activationId);

      if (cast && packet.type === 'damage' && packet.actorType === ACTOR.PLAYER && packet.skillId === cast.skill.id)
        cast.firstStrikeAt = Math.min(cast.firstStrikeAt, packet.at);
    },
    resetCooldowns() {
      // Trait-triggered skills share ordinary recharge; passive trait ICDs remain in the separate proc registry.
      cooldownController.resetAll();
      lockouts.clear();
    }
  };
}
