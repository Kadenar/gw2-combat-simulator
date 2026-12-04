import { normalizedName as normalized, recordedActionSkill } from '#gw2/integrations/logs/shared/rotation/catalog.js';
import type {
  LogActionNormalizationContext,
  RecordedLogAction
} from '#gw2/integrations/logs/shared/rotation/normalization.js';
import { selectedSkillIdSet } from '#gw2/platform/builds/selected-skills.js';
import { quantizeGw2ActionTimingMs } from '#gw2/platform/combat/action-tick.js';
import { referenceCastTimeMs } from '#gw2/platform/execution/cast-timing.js';
import type { SkillId } from '#gw2/platform/skills/types.js';
import { ENGINEER_SKILL_IDS as ID } from '#gw2/professions/engineer/data/ids.js';
import type { EngineerSkill } from '#gw2/professions/engineer/types.js';

const KIT_SWAP_SIGNAL_WINDOW_MS = 25;
const PHOTON_FORGE_TRANSITION_IDS = new Set([42938, 41123, 45219]);
// Vent Exhaust, Overheat, and the mech's Rocket Punch are generated consequences, not player inputs.
const TRIGGERED_PROC_SKILL_IDS = new Set([43630, 43937, 63185]);

/** Restores old EI Devastator pseudo-casts whose duration was emitted as one 80 ms tick despite a complete cast. */
function restoreLegacyDevastatorCast(
  context: LogActionNormalizationContext,
  action: RecordedLogAction
): RecordedLogAction {
  if (
    action.rawSkillId !== ID.DEVASTATOR ||
    action.status !== 'reduced' ||
    quantizeGw2ActionTimingMs(action.end - action.start) !== 80
  ) {
    return action;
  }

  const castTimeMs = referenceCastTimeMs(recordedActionSkill(action, context));

  if (castTimeMs <= 0 || Number(action.expectedDurationMs) < castTimeMs - 80) return action;

  return { ...action, end: action.start + castTimeMs, status: 'completed', expectedDurationMs: castTimeMs };
}

/** Equip IDs connect recorded bundle skills to their equip and stow actions. */
function equippedKitId(skill: EngineerSkill | null): SkillId | null {
  return skill?.kitTransition === 'equip' ? skill.id : null;
}

function kitStow(
  context: LogActionNormalizationContext,
  kit: SkillId,
  action: RecordedLogAction
): RecordedLogAction | null {
  const skill = context.catalog?.skills.find(
    (candidate: EngineerSkill) => candidate.kitTransition === 'stow' && candidate.kitId === kit
  );

  if (!skill || typeof skill.id !== 'number') return null;

  return {
    ...action,
    rawSkillId: Number(skill.id),
    rawName: skill.name,
    canonicalSkillId: Number(skill.id),
    canonicalName: skill.name
  };
}

/** Converts represented kit swaps and mine detonations without inserting missing preparation. */
export function reconstructEngineerDependencies(context: LogActionNormalizationContext): readonly RecordedLogAction[] {
  const selectedSkills = selectedSkillIdSet(
    context.professionConfig?.selectedSkillIds as Parameters<typeof selectedSkillIdSet>[0]
  );
  const selectedKits =
    context.catalog?.skills.filter((skill) => selectedSkills.has(skill.id) && equippedKitId(skill) != null) ?? [];
  const kitSwapSignals = context.recordedActions.filter(
    (action) => action.isSwap && normalized(action.rawName) === 'weapon swap'
  );
  // Pair corroborating bundle signals before traversal: EI's skill-group order can put the signal first.
  const pairedKitSwapSignals = new Set<number>();
  const sorted = context.recordedActions
    .map((action) => restoreLegacyDevastatorCast(context, action))
    .map((action) => {
      const equippedKit = equippedKitId(recordedActionSkill(action, context));

      if (!equippedKit) return action;

      // EI derives both rows from one kit transition; snap their millisecond jitter so an outgoing weapon cast wins the tie.
      const signal = kitSwapSignals.find(
        (candidate) => candidate.start >= action.start && candidate.start - action.start <= KIT_SWAP_SIGNAL_WINDOW_MS
      );

      if (signal) pairedKitSwapSignals.add(signal.eventIndex);

      const outgoingCast = signal
        ? context.recordedActions.find((candidate) => {
            const skill: EngineerSkill | null = recordedActionSkill(candidate, context);
            return (
              candidate.start === signal.start && normalized(skill?.type) === 'weapon' && skill?.kitId !== equippedKit
            );
          })
        : null;
      return outgoingCast && signal
        ? { ...action, start: signal.start, end: signal.start, eventIndex: outgoingCast.eventIndex + 0.5 }
        : action;
    })
    .sort((left, right) => left.start - right.start || left.eventIndex - right.eventIndex);
  const result: RecordedLogAction[] = [];
  const forgeTransitions = sorted.filter((action) => PHOTON_FORGE_TRANSITION_IDS.has(action.rawSkillId));
  let activeKit: SkillId | null = null;
  let activeKitCast: RecordedLogAction | null = null;
  let stowedKitCast: RecordedLogAction | null = null;

  for (const [index, action] of sorted.entries()) {
    // EI reports do not always label known trait procs, so reject their fixed IDs before reconstructing player inputs.
    if (TRIGGERED_PROC_SKILL_IDS.has(action.rawSkillId)) continue;

    const skill: EngineerSkill | null = recordedActionSkill(action, context);

    // A recorded kit attack proves which bundle is active even when its opening equip was omitted.
    // Track that evidence for later stows without inventing the missing preparation input.
    if (normalized(skill?.type) === 'weapon') {
      activeKitCast = skill?.kitId != null ? action : null;
      stowedKitCast = null;

      if (skill?.kitId != null) activeKit = skill.kitId;
    }

    // Forge replaces the kit itself, even when the log omits its paired bundle-change signal.
    if (PHOTON_FORGE_TRANSITION_IDS.has(action.rawSkillId)) {
      activeKit = null;
      activeKitCast = null;
      stowedKitCast = null;
    }

    const equippedKit = equippedKitId(skill);

    if (equippedKit) {
      result.push(action);
      activeKit = equippedKit;
      activeKitCast = null;
      stowedKitCast = null;
      continue;
    }

    if (action.isSwap && normalized(action.rawName) === 'weapon swap') {
      if (pairedKitSwapSignals.has(action.eventIndex)) continue;

      // Suppress Forge bundle changes before they can become redundant kit stows, including earlier tied signals.
      if (forgeTransitions.some((forge) => Math.abs(action.start - forge.start) <= KIT_SWAP_SIGNAL_WINDOW_MS)) {
        activeKit = null;
        activeKitCast = null;
        stowedKitCast = null;
        continue;
      }

      if (activeKit) {
        const stow = kitStow(context, activeKit, action);

        if (stow) result.push(stow);

        // Stowing during a kit cast can emit another bar-change signal when that same cast finishes.
        stowedKitCast = stow && activeKitCast && action.start < activeKitCast.end ? activeKitCast : null;
        activeKitCast = null;
        activeKit = null;
        continue;
      }

      if (stowedKitCast && Math.abs(action.start - stowedKitCast.end) <= KIT_SWAP_SIGNAL_WINDOW_MS) {
        stowedKitCast = null;
        continue;
      }

      stowedKitCast = null;

      // EI can omit a kit equip when no kit attack follows. Paired bundle swaps plus one equipped kit
      // identify the transition without guessing a kit for ambiguous loadouts or moving either timestamp.
      if (selectedKits.length === 1) {
        const nextBarAction = sorted.slice(index + 1).find((candidate) => {
          const nextSkill = recordedActionSkill(candidate, context);
          return candidate.isSwap || nextSkill?.type === 'Weapon' || equippedKitId(nextSkill) != null;
        });

        if (nextBarAction?.isSwap && normalized(nextBarAction.rawName) === 'weapon swap') {
          const kit = selectedKits[0];
          result.push({
            ...action,
            rawSkillId: Number(kit.id),
            rawName: kit.name,
            canonicalSkillId: Number(kit.id),
            canonicalName: kit.name
          });
          activeKit = kit.id;
          continue;
        }
      }
    }

    const actionName = normalized(skill?.name || action.canonicalName || action.rawName);
    const isMineDetonation =
      actionName === 'detonate' ||
      (action.rawSkillId < 0 && normalized(action.rawName).startsWith('detonate (throw mine'));

    if (isMineDetonation) {
      result.push(action.rawSkillId < 0 ? { ...action, canonicalSkillId: 6162, canonicalName: 'Detonate' } : action);
      continue;
    }

    result.push(action);
  }

  return result.sort((left, right) => left.start - right.start || left.eventIndex - right.eventIndex);
}
