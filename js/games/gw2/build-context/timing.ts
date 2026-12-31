/** Both file imports and headless runs reject invalid timing metadata before applying defaults. */
import {
  CONDITION_TICK_OFFSET_MAX_MS,
  CONDITION_TICK_OFFSET_STEP_MS,
  isConditionTickOffsetMs
} from '#gw2/platform/combat/condition-clock.js';
import {
  normalizeTransitionDelays,
  TRANSITION_DELAY_KEYS,
  type TransitionDelays
} from '#gw2/platform/execution/transition-lockouts.js';

/** Absent metadata leaves the reader's own setting alone. An explicit unsupported value fails instead of snapping. */
export function readRotationConditionTickOffset(payload: unknown): number | null {
  if (!payload || typeof payload !== 'object' || !Object.hasOwn(payload, 'conditionTickOffsetMs')) return null;

  const value = (payload as { conditionTickOffsetMs: unknown }).conditionTickOffsetMs;

  if (!isConditionTickOffsetMs(value)) {
    throw new Error(
      `Condition tick offset must be between 0 and ${CONDITION_TICK_OFFSET_MAX_MS} ms in ${CONDITION_TICK_OFFSET_STEP_MS} ms steps.`
    );
  }

  return value;
}

/** Absent metadata leaves workspace settings alone; explicit malformed values must not reset them. */
export function readRotationTransitionDelays(payload: unknown): TransitionDelays | null {
  if (!payload || typeof payload !== 'object' || !Object.hasOwn(payload, 'transitionDelays')) return null;

  const delays = (payload as { transitionDelays: unknown }).transitionDelays;

  if (
    !delays ||
    typeof delays !== 'object' ||
    Array.isArray(delays) ||
    TRANSITION_DELAY_KEYS.some((key) => {
      const value = (delays as Record<string, unknown>)[key];
      return typeof value !== 'number' || !Number.isFinite(value) || value < 0;
    })
  )
    throw new Error('Rotation transition delays must include every delay as a finite, non-negative number.');

  return normalizeTransitionDelays(delays);
}
