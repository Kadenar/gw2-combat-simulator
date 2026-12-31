import type { ProfessionAppState } from '#gw2/app/types.js';
import {
  normalizeTransitionDelays,
  TRANSITION_DELAY_KEYS,
  type TransitionDelays
} from '#gw2/platform/execution/transition-lockouts.js';

const DELAY_LABELS = {
  weaponSwapMs: 'weapon swap',
  forgeEntryMs: 'forge entry',
  forgeExitMs: 'forge exit',
  shroudEntryMs: 'shroud entry',
  shroudExitMs: 'shroud exit'
};

/** Only announce actual changes, with the persistence scope of the destination workspace. */
export function rotationTransitionDelayNotices(
  delays: TransitionDelays | null | undefined,
  app: ProfessionAppState
): string[] {
  if (!delays) return [];

  const current = normalizeTransitionDelays(app.simulationSettings?.transitionDelays);

  if (TRANSITION_DELAY_KEYS.every((key) => current[key] === delays[key])) return [];

  const values = TRANSITION_DELAY_KEYS.map((key) => `${DELAY_LABELS[key]} ${delays[key]} ms`).join(', ');
  const scope = app.workspace?.scenario ? 'this boss workspace' : 'Golem settings for every profession';
  return [
    `Transition delays: This file used ${values}. Applying this import will update ${scope}. Rotation Undo does not revert these settings.`
  ];
}
