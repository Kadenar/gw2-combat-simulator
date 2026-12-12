import type {
  LogActionNormalizationContext,
  RecordedLogAction
} from '#gw2/integrations/logs/shared/rotation/normalization.js';
import type { Gw2SelectedSkillLoadout } from '#gw2/platform/builds/selected-skills.js';
import { MESMER_SKILL_IDS } from '#gw2/professions/mesmer/data/ids.js';

const POWER_SPIKE_ID = 10212;
const BLINK_ID = 10200;

/** Shared EI identity keeps ambiguous-teleport reconstruction and its warning in agreement. */
export const BLINK_OR_PHASE_RETREAT_ID = -27;

/** Logs record Continuum Shift under its game ID. The catalog uses a synthetic ID for the same action. */
export const CONTINUUM_SHIFT_GAME_ID = 30747;

/** A return to Lacerating Chop after an ambush reveals a reset even when that Chop was canceled. */
function resolveAxeChainResets(actions: RecordedLogAction[]): void {
  let pending = false;
  let ambush: number | null = null;
  for (const [index, action] of actions.entries()) {
    // Instant cloak sources and shatters can overlap either attack. Swaps end the sequence.
    if (action.status === 'instant' && !action.isSwap) continue;

    const id = action.canonicalSkillId ?? action.rawSkillId;

    if (id === MESMER_SKILL_IDS.IMAGINARY_AXES) {
      if (pending && action.status !== 'interrupted') ambush = index;

      continue;
    }

    if (ambush != null && id === MESMER_SKILL_IDS.LACERATING_CHOP)
      actions[ambush] = { ...actions[ambush], resetAutoattackChain: true };

    ambush = null;
    pending =
      (id === MESMER_SKILL_IDS.LACERATING_CHOP && action.status !== 'interrupted') ||
      id === MESMER_SKILL_IDS.ETHEREAL_CHOP ||
      (id === MESMER_SKILL_IDS.MIRROR_STRIKES && action.status === 'interrupted');
  }
}

/** Resolves represented Mesmer inputs and avoids replaying cloak gains as additional dodges. */
export function normalizeMesmerLogActions(context: LogActionNormalizationContext): readonly RecordedLogAction[] {
  const config = context.professionConfig;
  const selectedSkills = config?.selectedSkillIds as Gw2SelectedSkillLoadout | undefined;
  // EI combines these teleports. A staff build without Blink makes the represented input unambiguous.
  const phaseRetreatOnly =
    selectedSkills != null &&
    !selectedSkills.includes(BLINK_ID) &&
    (context.recordedActions.some(
      (action) => context.catalog?.skillsById.get(action.canonicalSkillId ?? action.rawSkillId)?.weapon === 'Staff'
    ) ||
      [config?.primaryWeapon, config?.weaponSet2Primary].includes('Staff'));

  const actions = context.recordedActions.flatMap((action) => {
    if (action.rawSkillId === BLINK_OR_PHASE_RETREAT_ID && action.canonicalSkillId == null && phaseRetreatOnly) {
      return [{ ...action, canonicalSkillId: MESMER_SKILL_IDS.PHASE_RETREAT, canonicalName: 'Phase Retreat' }];
    }

    // Power Spike overlaps the current cast and anchors the next player input on the same timeline.
    if (action.rawSkillId === POWER_SPIKE_ID) return [{ ...action, concurrentTimeline: true }];

    if (context.profile.specializationId !== 'mirage' || action.rawSkillId !== -17) return [action];

    // Preserve sources identified from the raw adapter's buff, damage and effect evidence.
    if (action.canonicalSkillId != null && action.canonicalSkillId !== -17) {
      return context.recordedActions.some(
        (other) =>
          other !== action && other.rawSkillId === action.canonicalSkillId && Math.abs(other.start - action.start) < 10
      )
        ? []
        : [action];
    }

    const source = context.recordedActions.some(
      (other) =>
        [10190, 10191, 49068, -63, 10192, 10287, 43064, 45046].includes(other.rawSkillId) &&
        Math.abs(other.start - action.start) < 10
    );
    return source ? [] : [action];
  });

  if (context.profile.specializationId === 'mirage') resolveAxeChainResets(actions);

  return actions;
}
