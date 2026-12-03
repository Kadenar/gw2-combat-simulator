import type {
  EvtcProfessionReconstructionContext,
  EvtcRecordedRotationAction
} from '#gw2/integrations/logs/evtc/rotation/professions/types.js';
import { recordedActionSkill } from '#gw2/integrations/logs/shared/rotation/catalog.js';
import { allianceSlots, type AllianceFaction } from '#gw2/professions/revenant/data/alliance.js';
import { REVENANT_SKILL_IDS as ID } from '#gw2/professions/revenant/data/ids.js';

/** Restore faction switches before their first dependent skill so native Balance in Discord rewards can run. */
export function restoreVindicatorAllianceTactics(
  context: EvtcProfessionReconstructionContext
): readonly EvtcRecordedRotationAction[] {
  const tactics = context.catalog?.skillsById.get(ID.ALLIANCE_TACTICS);

  if (context.profile.specializationId !== 'vindicator' || !context.catalog || !tactics) return context.recordedActions;

  const { factionBySkill } = allianceSlots(context.catalog.skillsById);
  // Replay starts in Luxon and preserves its faction through ordinary legend swaps.
  let faction: AllianceFaction = 'Luxon';
  const restored: EvtcRecordedRotationAction[] = [];
  const reordered = new Set<EvtcRecordedRotationAction>();
  for (const action of context.recordedActions) {
    if (reordered.has(action)) continue;

    const skill = recordedActionSkill(action, context);

    if (skill?.id === ID.ALLIANCE_TACTICS) {
      faction = faction === 'Luxon' ? 'Kurzick' : 'Luxon';
    } else {
      const required = skill && factionBySkill.get(skill.id);

      if (required && required !== faction) {
        // Arc may order a simultaneous F3 record after the skill it enabled. Move that record instead of duplicating it.
        const explicit = context.recordedActions.find(
          (candidate) =>
            candidate.start === action.start &&
            !reordered.has(candidate) &&
            !restored.includes(candidate) &&
            recordedActionSkill(candidate, context)?.id === ID.ALLIANCE_TACTICS
        );

        if (explicit) reordered.add(explicit);

        // The faction skill proves a switch was needed, but only bounds its time. Preserve explicit casts above.
        restored.push(
          explicit ?? {
            start: action.start,
            end: action.start,
            eventIndex: action.eventIndex,
            rawSkillId: ID.ALLIANCE_TACTICS,
            rawName: tactics.name,
            status: 'instant',
            expectedDurationMs: 0,
            metadataAccurate: false,
            evidence: 'synthesized'
          }
        );
        faction = required;
      }
    }

    restored.push(action);
  }

  return restored;
}

/** Mark an airborne autoattack when an owned strike landed during the interval identified by shared normalization. */
export function markVindicatorDodgeAutos(
  context: EvtcProfessionReconstructionContext
): readonly EvtcRecordedRotationAction[] {
  return context.recordedActions.map((action) => {
    if (!action.concurrentTimeline) return action;

    const landed = context.evidence.eventsBySkill
      .get(action.rawSkillId)
      ?.some(
        ({ event }) =>
          event.source === context.playerAddress &&
          event.stateChange === 0 &&
          event.buff === 0 &&
          event.value > 0 &&
          event.time >= action.start &&
          event.time <= action.end
      );
    return landed ? { ...action, vindicatorDodgeAuto: true } : action;
  });
}
