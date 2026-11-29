import type { ChargeGrant } from '#gw2/platform/combat/resources/charges.js';
import { ENDURANCE } from '#gw2/platform/combat/resources/endurance-rules.js';
import { createStealthState, type StealthState } from '#gw2/platform/combat/stealth.js';
import type { Gw2ResolverEvent } from '#gw2/platform/events/resolver-event.js';
import type { ProfessionBalanceContext } from '#gw2/platform/profession-definition/balance-context.js';
import type { Gw2PlanningStateInput } from '#gw2/platform/results/types.js';
import type { SkillId } from '#gw2/platform/skills/types.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';
import {
  thiefInitiativeCapacity,
  thiefInitiativeRegenerationRate,
  thiefStartingInitiative
} from '#gw2/professions/thief/core/mechanics/resources.js';
import { THIEF_SKILL_IDS as ID } from '#gw2/professions/thief/data/ids.js';
import type { ThiefConfig } from '#gw2/professions/thief/types.js';
import { boundedInteger } from '#kernel/core/numeric.js';
import type { ActivationClaims } from '#kernel/execution/activation-claims.js';
import { createPeriodicTaskState, type PeriodicTaskState } from '#kernel/execution/periodic-task.js';
import { createResourceClock, type ResourceClock } from '#kernel/resources/accrual.js';

/** One engine-owned axe capacity is shared by starting state, live acquisition and preview inputs. */
export const MAXIMUM_SPINNING_AXES = 6;

interface ThievesGuildState {
  /** Combat activation starts the parallel streams once per summon. */
  started: boolean;
  readonly ownerId: string;
  readonly expiresAt: number;
}

/** An ally's venom batch keeps the granting cast's identity and cause, which its spends report. */
export interface AlliedVenomBatch extends ChargeGrant {
  readonly castId: string;
  readonly cause: Gw2ResolverEvent | null;
}

export interface ThiefCoreState extends StealthState {
  /** Mobility refreshes one pending attack reward instead of stacking charges. */
  deftInitiationArmed: boolean;
  /** Same-tick hostile impacts must reveal a new stealth grant regardless of queue insertion order. */
  lastStealthBreakingStrike: { at: number; skillId: SkillId } | null;
  initiative: ResourceClock;
  hiddenKillerUntil: number;
  /** A singleton choice represents a forced grant or a locked Improvisation reuse. */
  storedStolenSkillIds: SkillId[];
  storedStolenSkillCount: number;
  kneeling: boolean;
  endurance: ResourceClock;
  leadAttackExpirations: number[];
  spearChainStage: number;
  spearPreviousSkillId: SkillId | null;
  /** Retain each axe's source so recall repeats that projectile's damage and conditions. */
  spinningAxes: { skillId: SkillId; expiresAt: number }[];
  /** Outgoing projectiles are recallable before landing, but do not occupy grounded slots yet. */
  outboundAxes: { id: string; skillId: SkillId }[];
  /** Expiry-ordered player grants; active counts ignore expired entries until that pool's next grant prunes them. */
  venomChargeBatches: Record<string, ChargeGrant[]>;
  /** Each assumed ally's venom batches, keyed by `${allyIndex}:${skillId}`; the allied controller supplies strikes. */
  alliedVenomChargeBatches: Record<string, AlliedVenomBatch[]>;
  activeThievesGuild: ThievesGuildState | null;
  activationClaims: ActivationClaims;
  /** Track when another strike can consume Deadly Ambition for the active cast. */
  deadlyAmbitionOpportunity: { id: string; skillId: SkillId; firstEligibleAt: number } | null;

  /** The pending Infiltrator's Signet pulse instant; earlier queued pulses retire themselves. */
  infiltratorsSignetPassive: PeriodicTaskState;
  /** The instant a landed strike last broke stealth, claimable by one same-instant stealth attack. */
  strikeBrokeStealthAt: number | null;
  /** A committed axe or scepter step replaces the deadline for its own chain. */
  autoattackChainDeadlines: Partial<Record<SkillId, number>>;
  /** When the follow-up was cancelled. Volley can preserve it only as the next player cast at that same instant. */
  cancelledAxeFollowupAt: number | null;
}

// Initialize bounded initiative and endurance plus complete stealth, venom,
// preparation, weapon-chain, stolen-skill, and trait bookkeeping.
export function createThiefCoreState(
  config: ThiefConfig,
  preparation: { balanceContext: ProfessionBalanceContext }
): ThiefCoreState {
  // Standalone construction (attribute previews) shares the runtime policy's calculations, so the pool it builds
  // matches the one simulation initializes from the same selected tuning; nobody kneels before combat.
  const context = { ...preparation.balanceContext, config };
  const maximumInitiative = thiefInitiativeCapacity(context.catalog, context);
  return {
    deftInitiationArmed: false,
    lastStealthBreakingStrike: null,
    initiative: {
      ...createResourceClock(thiefStartingInitiative(config, maximumInitiative)),
      maximum: maximumInitiative,
      unitsPerSecond: thiefInitiativeRegenerationRate({ kneeling: false }, context.catalog)
    },
    ...createStealthState(),
    hiddenKillerUntil: 0,
    storedStolenSkillIds: [],
    storedStolenSkillCount: 0,
    kneeling: false,
    endurance: createResourceClock(ENDURANCE.maximum),
    leadAttackExpirations: [],
    spearChainStage: 0,
    spearPreviousSkillId: null,
    // Starting axes persist through setup; combat entry starts their ordinary ten-second recall window.
    spinningAxes: Array.from(
      { length: boundedInteger(config.initialSpinningAxes, 0, 0, MAXIMUM_SPINNING_AXES) },
      () => ({
        skillId: ID.SPINNING_AXE,
        expiresAt: Infinity
      })
    ),
    outboundAxes: [],
    venomChargeBatches: {},
    alliedVenomChargeBatches: {},
    activeThievesGuild: null,
    activationClaims: {},
    deadlyAmbitionOpportunity: null,

    infiltratorsSignetPassive: createPeriodicTaskState(),
    strikeBrokeStealthAt: null,
    autoattackChainDeadlines: {},
    cancelledAxeFollowupAt: null
  };
}

/** Select public fields without mutating their owner; the planning observer detaches the result. */
export function projectThiefCorePlanningState(input: Gw2PlanningStateInput) {
  const state = (input.profession as { core: ReturnType<typeof createThiefCoreState> }).core;
  return {
    [STATE.INITIATIVE]: state.initiative,
    [STATE.STEALTH_STARTED_AT]: state.stealthStartedAt,
    [STATE.STEALTH_UNTIL]: state.stealthUntil,
    [STATE.REVEALED_UNTIL]: state.revealedUntil,
    [STATE.STORED_STOLEN_SKILL_IDS]: state.storedStolenSkillIds,
    [STATE.STORED_STOLEN_SKILL_COUNT]: state.storedStolenSkillCount,
    [STATE.KNEELING]: state.kneeling,
    [STATE.ENDURANCE]: state.endurance,
    [STATE.LEAD_ATTACK_EXPIRATIONS]: state.leadAttackExpirations,
    [STATE.SPEAR_CHAIN_STAGE]: state.spearChainStage,
    [STATE.SPEAR_PREVIOUS_SKILL_ID]: state.spearPreviousSkillId,
    [STATE.SPINNING_AXES]: state.spinningAxes,
    [STATE.OUTBOUND_AXES]: state.outboundAxes,
    [STATE.ACTIVE_THIEVES_GUILD]: state.activeThievesGuild
  };
}
