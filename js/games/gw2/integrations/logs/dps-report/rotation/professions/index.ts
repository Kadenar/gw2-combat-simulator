import { applyMechanistAnimations } from '#gw2/integrations/logs/dps-report/rotation/professions/mechanist.js';
import { resolveMirageCloaks } from '#gw2/integrations/logs/dps-report/rotation/professions/mirage.js';
import { rangerSourceGroups } from '#gw2/integrations/logs/dps-report/rotation/professions/ranger.js';
import { applyWarriorSignetEvidence } from '#gw2/integrations/logs/dps-report/rotation/professions/warrior.js';
import type { DpsReportPlayer, DpsReportRotationGroup } from '#gw2/integrations/logs/dps-report/types.js';
import type { RotationCatalog } from '#gw2/integrations/logs/shared/rotation/catalog.js';
import type {
  LogActionNormalizationContext,
  RecordedLogAction
} from '#gw2/integrations/logs/shared/rotation/normalization.js';
import { normalizeLogProfessionActions } from '#gw2/integrations/logs/shared/rotation/professions/index.js';
import { alignConduitHazeCombatOffset } from '#gw2/integrations/logs/shared/rotation/professions/revenant/conduit.js';
import type { RotationProfessionProfile } from '#gw2/integrations/logs/shared/rotation/profiles.js';

/** Each profession chooses its cast evidence. All selected groups use the same EI decoder and phase rules. */
export function dpsReportSourceGroups(
  player: DpsReportPlayer,
  profile: RotationProfessionProfile,
  catalog: RotationCatalog | null
): readonly DpsReportRotationGroup[] {
  return profile.professionId === 'ranger' ? rangerSourceGroups(player, profile, catalog) : player.rotation;
}

/** Refines decoded actions with report evidence outside the selected cast groups, such as buff timelines or minions. */
export function applyDpsReportProfessionEvidence(
  actions: RecordedLogAction[],
  player: DpsReportPlayer,
  profile: RotationProfessionProfile,
  catalog: RotationCatalog | null
): RecordedLogAction[] {
  if (profile.professionId === 'warrior') return applyWarriorSignetEvidence(actions, player);

  return profile.specializationId === 'mechanist' ? applyMechanistAnimations(actions, player, catalog) : actions;
}

/** Resolve report-specific inputs after shared rules have removed gains already explained by recorded skills. */
export function normalizeDpsReportProfessionActions(
  context: LogActionNormalizationContext,
  player: DpsReportPlayer,
  phaseStart: number
): readonly RecordedLogAction[] {
  const actions = normalizeLogProfessionActions(context);
  switch (context.profile.specializationId) {
    case 'mirage':
      return resolveMirageCloaks(actions, player, context.professionConfig);
    case 'conduit':
      // A Haze launch can end before logging starts. Keep combat entry on its first hit.
      return alignConduitHazeCombatOffset(actions, context.catalog, phaseStart);
    default:
      return actions;
  }
}
