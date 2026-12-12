/**
 * Hostile-target model: which packets face the target or establish combat, the condition vocabulary, and configured
 * and runtime condition stacks. Targets never carry boons.
 */
import type { EncounterController } from '#gw2/platform/combat/state/encounter.js';
import { ACTOR, CONDITION } from '#gw2/platform/constants.js';
import type { SimulationEvent } from '#gw2/platform/events/events.js';
import type { Gw2Config } from '#gw2/platform/simulation/config.js';
import { isTimeKeyInWindow, timeKey } from '#kernel/core/clock.js';

/** Full large-golem overlap requires at least its measured 700-unit diameter. */
export function hitboxSizeForWidth(width: number): 'small' | 'large' {
  return width >= 700 ? 'large' : 'small';
}

/** Accepted player/summon target actions establish combat before their first damage payout. */
export function isCombatEntryEvent(event: { readonly type: string; readonly actorType?: string }): boolean {
  const type = event.type;

  if (type === 'combat_start') return true;

  return (
    (type === 'damage' || type === 'condition' || type === 'control') &&
    (event.actorType === ACTOR.PLAYER || event.actorType === ACTOR.SUMMON)
  );
}

/** Identifies enemy-facing packets, which targeting options may suppress or delay independently of self effects. */
export function isHostileTargetEvent(event: { readonly type: string }): boolean {
  const type = event.type;
  return type === 'damage' || type === 'condition' || type === 'condition_tick' || type === 'control';
}

/** Combat Start blocks target damage and conditions; control skill-use notifications can still trigger relic buffs. */
export function isPrecombatTargetEffect(event: SimulationEvent): boolean {
  return event.type !== 'control' && isHostileTargetEvent(event);
}

/** Suppresses enemy-facing packets from a cast aimed away while retaining its setup and self effects. */
export function missesTarget(event: SimulationEvent): boolean {
  return event.offTarget === true && isHostileTargetEvent(event);
}

// Producers and consumers share runtime condition names without spelling aliases.
export const GW2_DAMAGING_CONDITIONS = Object.freeze([
  CONDITION.BLEEDING,
  CONDITION.BURNING,
  CONDITION.CONFUSION,
  CONDITION.POISONED,
  CONDITION.TORMENT
] as const);
const DAMAGING_CONDITION_SET = new Set<string>(GW2_DAMAGING_CONDITIONS);

export const CANONICAL_TARGET_CONDITIONS: readonly string[] = Object.freeze(Object.values(CONDITION).sort());

const canonicalConditionNames = new Map<string, string>();

/**
 * Normalizes casing and whitespace; condition producers must use the canonical vocabulary.
 * Supplemental names retain a stable title-cased form without accepting obsolete synonyms.
 */
export function canonicalTargetConditionName(value: unknown): string {
  const text = String(value || '');
  // Producers and queries reuse a small vocabulary, so each spelling is normalized once instead of per stack query.
  let name = canonicalConditionNames.get(text);

  if (name === undefined) {
    const normalized = text.trim().toLowerCase();
    name = normalized ? normalized.charAt(0).toUpperCase() + normalized.slice(1) : '';
    canonicalConditionNames.set(text, name);
  }

  return name;
}

/** Checks damaging-condition membership independently of casing and whitespace. */
export function isDamagingCondition(value: unknown): boolean {
  return DAMAGING_CONDITION_SET.has(canonicalTargetConditionName(value));
}

export const MAX_VULNERABILITY_STACKS = 25;

/** Effective intensity belongs to combat: non-damaging conditions represent presence, except Vulnerability. */
export function conditionStackLimit(name: string): number | null {
  return isDamagingCondition(name)
    ? null
    : canonicalTargetConditionName(name) === CONDITION.VULNERABILITY
      ? MAX_VULNERABILITY_STACKS
      : 1;
}

function normalizeTargetConditions(
  conditions: Readonly<Record<string, number | boolean>>
): ReadonlyMap<string, number | boolean> {
  const normalized = new Map<string, number | boolean>();
  for (const [condition, value] of Object.entries(conditions)) {
    const name = canonicalTargetConditionName(condition);

    if (!normalized.has(name)) normalized.set(name, value);
  }

  return normalized;
}

/**
 * Resolves a configured target condition independently of casing and whitespace.
 * Configured value or 0 if not found
 * @private
 */
function configuredConditionValue(
  config: Gw2Config,
  name: string,
  normalizedConditions: ReadonlyMap<string, number | boolean> | null = null
): number | boolean {
  const canonicalName = canonicalTargetConditionName(name);
  const conditions = config.target?.conditions || {};

  if (Object.hasOwn(conditions, canonicalName)) {
    return conditions[canonicalName];
  }

  if (normalizedConditions) {
    return normalizedConditions.get(canonicalName) ?? 0;
  }

  const entry = Object.entries(conditions).find(
    ([condition]) => canonicalTargetConditionName(condition) === canonicalName
  );

  if (entry) return entry[1];

  return 0;
}

/** Creates a normalized lookup for permanent target-condition stacks. */
export function createPermanentTargetConditionStacks(config: Gw2Config): (name: string) => number {
  const normalizedConditions = normalizeTargetConditions(config.target?.conditions || {});
  return (name: string): number => {
    const value = configuredConditionValue(config, name, normalizedConditions);

    if (value === true) return 1;

    return Math.min(conditionStackLimit(name) ?? Infinity, Math.max(0, Number(value) || 0));
  };
}

/**
 * Returns the target's permanent condition stack count as a non-negative number.
 * Boolean true means one stack. Numeric values are capped at the condition's intensity limit.
 * @example
 * permanentTargetConditionStacks(config, "Vulnerability") // Returns 2 when configured with two stacks.
 */
export function permanentTargetConditionStacks(config: Gw2Config, name: string): number {
  const value = configuredConditionValue(config, name);

  if (value === true) return 1;

  return Math.min(conditionStackLimit(name) ?? Infinity, Math.max(0, Number(value) || 0));
}

/** Live conditions end at natural expiry or retirement, independently of clipped presentation fields. */
export function conditionApplicationExpiry(application: Gw2RuntimeConditionApplication): number {
  return Math.min(application.naturalExpiresAt, application.removedAt ?? Infinity);
}

function activeRuntimeStackWeight(
  application: Gw2RuntimeConditionApplication,
  atKey: number,
  targetKey?: string
): number {
  // Conditions belong to one encounter target and health bar, including when damage queries temporarily switch targets.
  if (targetKey !== undefined && application.encounterTargetKey !== targetKey) return 0;

  return isTimeKeyInWindow(atKey, application.at, conditionApplicationExpiry(application))
    ? Math.max(0, application.stacks)
    : 0;
}

/**
 * Gets the active player-applied stacks recorded by scheduler or resolver
 * runtime state. Retirement shortens expiry, so one half-open lifetime governs
 * both condition queries and resolver stack counts. A stack is visible only
 * after insertion and becomes inactive at its expiry timestamp.
 */
export function runtimeTargetConditionStacks(
  runtime: Gw2RuntimeStateLike | null | undefined,
  name: string,
  at: number
): number {
  if (!runtime?.conditionState) return 0;

  const canonicalName = canonicalTargetConditionName(name);
  // Runtime writers store canonical condition names, so queries need only one lookup.
  const entry = runtime.conditionState.get(canonicalName);
  // Target ownership cannot change during this query; resolve its key once for the entire stack history.
  const targetKey = runtime.encounter?.activeTargetKey;

  if (!entry?.stacks.length) return 0;

  // All applications share the query instant; normalize it once while preserving half-open microsecond lifetimes.
  const atKey = timeKey(at);
  return Math.min(
    conditionStackLimit(name) ?? Infinity,
    entry.stacks.reduce((sum, stack) => sum + activeRuntimeStackWeight(stack, atKey, targetKey), 0)
  );
}

/**
 * Gets target-condition stacks from permanent scenario assumptions plus
 * chronological runtime applications. Live queries may supply their cached permanent count.
 */
export function targetConditionStacks(
  config: Gw2Config,
  name: string,
  at: number,
  runtime: Gw2RuntimeStateLike | null = null,
  permanentStacks = permanentTargetConditionStacks(config, name)
): number {
  const maximum = conditionStackLimit(name) ?? Infinity;

  // Permanent assumptions already at the cap cannot gain intensity from nonnegative live stacks.
  if (permanentStacks >= maximum) return maximum;

  return Math.min(maximum, permanentStacks + runtimeTargetConditionStacks(runtime, name, at || 0));
}

/** Presence needs only one positive live stack; avoid summing a condition's full history for boolean queries. */
export function targetHasCondition(
  config: Gw2Config,
  name: string,
  at: number,
  runtime: Gw2RuntimeStateLike | null = null,
  permanentStacks = permanentTargetConditionStacks(config, name)
): boolean {
  if (permanentStacks > 0) return true;

  const stacks = runtime?.conditionState?.get(canonicalTargetConditionName(name))?.stacks;

  if (!stacks?.length) return false;

  // Presence checks share one target key even when scanning many expired or differently owned stacks.
  const targetKey = runtime?.encounter?.activeTargetKey;
  const atKey = timeKey(at || 0);
  for (let index = stacks.length - 1; index >= 0; index -= 1)
    if (activeRuntimeStackWeight(stacks[index]!, atKey, targetKey) > 0) return true;
  return false;
}

export interface Gw2TargetConfig {
  /** Holds target health at a declared percentage for unbounded targets and isolated previews. */
  readonly fixedHealthFraction?: number;
  readonly conditions?: Readonly<Record<string, number | boolean>>;
  readonly health?: number;
  readonly startingHealthFraction?: number;
  readonly armor?: number;
  readonly moving?: boolean;
  /** A defiant golem never rotates, so it also stands in for flanking and behind-the-target bonuses. */
  readonly defiant?: boolean;
  /** Whether the target is casting; drives interrupt and activation-dependent rules. */
  readonly activatingSkills?: boolean;
  readonly confusionActivationsPerSecond?: number;
}

/** Query consumers read the accepted application directly, without a second copy of its lifetime or weight. */
export interface Gw2RuntimeConditionApplication {
  readonly encounterTargetKey?: string;
  readonly at: number;
  readonly naturalExpiresAt: number;
  readonly removedAt?: number;
  readonly stacks: number;
}

export interface Gw2RuntimeConditionEntry {
  readonly stacks: readonly Gw2RuntimeConditionApplication[];
}

export interface Gw2RuntimeStateLike {
  readonly encounter?: Pick<
    EncounterController,
    'activeTargetKey' | 'remainingHealthFraction' | 'maximumHealth' | 'remainingHealth'
  >;
  readonly conditionState?: ReadonlyMap<string, Gw2RuntimeConditionEntry>;
  readonly totals?: {
    readonly strike?: number;
    readonly condition?: number;
  };
}
