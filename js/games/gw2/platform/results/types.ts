import type { EffectState } from '#gw2/platform/combat/effect-state.js';
import type { AnnouncedEffectState } from '#gw2/platform/effects/emission.js';
import type { SimulationEvent } from '#gw2/platform/events/events.js';
import type { Gw2ResolverEvent } from '#gw2/platform/events/resolver-event.js';
import type { AvailabilityResult } from '#gw2/platform/execution/availability.js';
import type { SkillFlipWindows } from '#gw2/platform/execution/skill-flips.js';
import type { DamageReportProjection } from '#gw2/platform/results/damage-report.js';
import type { Gw2SimulationDiagnostic } from '#gw2/platform/results/diagnostics.js';
import type { RotationApm } from '#gw2/platform/results/rotation-apm.js';
import { SHARED_STATE_IDS as STATE } from '#gw2/platform/results/state-ids.js';
import type { Gw2Config } from '#gw2/platform/simulation/config.js';
import type { CanonicalCatalog, SkillId } from '#gw2/platform/skills/types.js';
import type { SimulationRandom } from '#kernel/core/simulation-random.js';

/** Declare detached combat and planning observations, independently of runtime construction. */

/** One reported rotation cast, positioned on the result timeline in milliseconds. */
export interface SimulationStep {
  /** Connects this observed cast to its originating command in the authored rotation. */
  readonly rotationCommandIndex: number;
  readonly skillName: string;
  /** Stable cast identity used by result analysis without relying on display names or bar positions. */
  readonly skillId?: SkillId;
  /** Scheduled start in milliseconds, used to position this step on the timeline. */
  readonly start: number;
  readonly end: number;
  readonly activationId?: string;
  /** Destination of a confirmed equipment swap, retained even after target death ends combat reporting. */
  readonly weaponSwapTo?: number;
  readonly fullCastMs?: number;
  readonly interrupted?: boolean;
  /** Millisecond timestamp through which this cast still reserves its execution lane after ending. */
  readonly castLockoutEnd?: number;
  /** Identifies an interrupted commit-mode cast that ended before every declared interrupt cutoff. */
  readonly cancelledBeforeCommit?: boolean;
  /** Identifies interrupted commit-mode casts whose damage had no commit cutoff and can therefore be reported as wasted time. */
  readonly missingInterruptCommit?: boolean;
  readonly invalid?: boolean;
  readonly invalidReason?: string;
}

/** Public projections read an observed state and immutable inputs, never execution controllers or future history. */
export interface Gw2PlanningStateInput<T extends object = object> {
  readonly profession: T;
  readonly time: number;
  readonly activeWeaponSet: number;
  readonly config: Gw2Config;
  readonly catalog: CanonicalCatalog;
}

/** Detached display facts; serial recharge work and lockouts remain owned by the live cooldown controller. */
export interface Gw2PlanningAmmo {
  readonly charges: number;
  readonly maximum: number;
  /** Absolute detection-tick deadline in seconds, or null when no charge is recovering. */
  readonly nextRechargeAt: number | null;
}

/** Shared observations are projected centrally alongside profession-owned public fields. */
export interface Gw2SharedProfessionPlanningState {
  readonly [STATE.AVAILABLE_FLIPS]: Readonly<SkillFlipWindows>;
  /** Expected step for every declared chain, including the root when no progress is pending. */
  readonly [STATE.AUTOATTACK_CHAINS]: Readonly<Record<string, SkillId>>;
}

export interface Gw2SimulationPlanningState {
  /** Distinguishes precombat authoring from combat, including equal-time entry commands. */
  readonly combatActive: boolean;
  /** Detached owner observations at the planning boundary, including continuation after death. */
  readonly effects: readonly EffectState[];
  /** Default-command profession gates at this boundary, not predicted scheduler acceptance. */
  readonly availability: Readonly<Record<string, AvailabilityResult>>;
  /** Observed planning boundary in seconds; includes authoring continuation after target death. */
  readonly atSeconds: number;
  /** Skill-ID-keyed cooldown deadlines and remaining durations are milliseconds. */
  readonly cooldownsBySkillId: Readonly<Record<string, { readyAtMs: number; remainingMs: number }>>;
  /** ID-keyed ammo avoids collisions between distinct skills sharing a display name. */
  readonly ammoBySkillId: Readonly<Record<string, Gw2PlanningAmmo>>;
  readonly activeWeaponSet: number;
  readonly profession: unknown;
}

export interface Gw2SimulationResult extends Gw2ResolverResult {
  readonly encounter?: import('#gw2/platform/combat/state/encounter.js').EncounterResult;
  readonly inputTrace: import('#gw2/platform/results/input-trace.js').InputTrace;
  readonly rotationApm: RotationApm;
  readonly steps: readonly SimulationStep[];
  readonly planningState: Gw2SimulationPlanningState;
}

/** Numeric output omits histories and end-state projections. */
export type Gw2SimulationScore = Pick<
  Gw2ResolverResult,
  | 'rotationEndTime'
  | 'observationEndTime'
  | 'combatEndTime'
  | 'combatStartTime'
  | 'hasExplicitCombatStart'
  | 'dpsStartTime'
  | 'dpsWindow'
  | 'firstHitTime'
  | 'lastHitTime'
  | 'deathTime'
  | 'totalDamage'
  | 'effectiveDamage'
  | 'healthCheckpoints'
  | 'dps'
  | 'strikeDamage'
  | 'conditionDamage'
  | 'environmentDamage'
  | 'environmentDps'
  | 'warnings'
  | 'sustainedAllyCoverage'
> & { readonly output: 'score' };

/** Batch consumers retain damage and proc facts without editor projections or chart histories. */
export type Gw2SimulationObservations = Omit<Gw2SimulationScore, 'output'> & {
  readonly output: 'observations';
  /** Logged proc events only; action, weapon-swap, and other execution events are omitted. */
  readonly events: Gw2ResolverResult['events'];
  /** Resolved damage and condition applications only; buff and other resolved rows are omitted. */
  readonly resolvedEvents: Gw2ResolverResult['resolvedEvents'];
  /** Proc timeline rows use the same clipping and ordering as detailed output. */
  readonly procSteps: Gw2ResolverResult['procSteps'];
};

export interface Gw2ResolverResult {
  /** Null means chart collection was not requested, rather than an empty effect history. */
  readonly effectReport: import('#gw2/platform/results/effect-report.js').EffectReport | null;
  /** Requested sustained coverage is independent of chart-history collection. */
  readonly sustainedAllyCoverage?: import('#gw2/platform/results/boon-generation.js').SustainedAllyCoverage;
  readonly boonGeneration: {
    readonly sustained: Readonly<
      Record<string, import('#gw2/platform/results/sustained-boon-generation.js').SustainedBoonByAudience>
    >;
    readonly boons: Readonly<
      Record<string, import('#gw2/platform/results/boon-generation.js').BoonGenerationByAudience>
    >;
  } | null;
  /** Absolute timeline boundaries in seconds, independent of the DPS start. */
  readonly rotationEndTime: number;
  readonly observationEndTime: number;
  readonly combatEndTime: number;
  readonly combatStartTime: number | null;
  readonly hasExplicitCombatStart: boolean;
  readonly dpsStartTime: number;
  readonly dpsWindow: number;
  readonly firstHitTime: number | null;
  readonly lastHitTime: number | null;
  readonly deathTime: number | null;
  readonly totalDamage: number;
  /** Player damage credited only up to a finite golem's remaining health. */
  readonly effectiveDamage: number;
  /** Null for encounters and targets without damage-driven finite health. */
  readonly healthCheckpoints: readonly import('#gw2/platform/results/health-checkpoints.js').HealthCheckpoint[] | null;
  readonly dps: number;
  readonly strikeDamage: number;
  readonly conditionDamage: number;
  readonly environmentDamage: number;
  readonly environmentDps: number;
  readonly breakdown: DamageReportProjection['breakdown'];
  readonly conditionBreakdown: DamageReportProjection['conditionBreakdown'];
  readonly environmentConditionBreakdown: DamageReportProjection['environmentConditionBreakdown'];
  readonly events: readonly SimulationEvent[];
  readonly resolvedEvents: Gw2ResolverEvent[];
  readonly procSteps: Gw2ProcStep[];
  /** Overridable procs the build could trigger, with this run's triggers and procs beside their chance. */
  readonly procRates: readonly import('#gw2/platform/results/proc-rate-observations.js').Gw2ProcRateObservation[];
  readonly warnings: Gw2SimulationDiagnostic[];
  readonly randomness: { mode: SimulationRandom['mode']; seed: number };
}

/** A detached timeline row for an executed announcement; rows never feed back into gameplay. */
export interface Gw2ProcStep {
  type: string;
  skill: string;
  sourceSkill: string;
  detail: string;
  icon: string;
  start: number;
  cooldownReduction?: number;
  /** Absolute effect-expiry time in milliseconds when the proc starts a timed state. */
  expiresAt?: number;
  /** Stack state after activation; a missing expiry keeps it until the next state or the result horizon. */
  effectState?: AnnouncedEffectState;
}
