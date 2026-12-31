import type { ProfessionAppState } from '#gw2/app/types.js';
import { normalizeConditionTickOffsetMs } from '#gw2/platform/combat/condition-clock.js';

/** Only explicit offset metadata changes the destination workspace; plain rotations retain its preference. */
export function rotationConditionTickOffsetNotices(
  offset: number | null | undefined,
  app: ProfessionAppState
): string[] {
  if (offset == null || offset === normalizeConditionTickOffsetMs(app.simulationSettings?.conditionTickOffsetMs))
    return [];

  const scope = app.workspace?.scenario ? 'this boss workspace' : 'Golem settings for every profession';
  return [
    `Condition tick offset: This file used ${offset} ms. Applying this import will update ${scope}. Rotation Undo does not revert this setting.`
  ];
}
