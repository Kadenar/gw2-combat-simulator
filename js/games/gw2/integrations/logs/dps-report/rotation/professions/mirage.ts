import type { DpsReportPlayer } from '#gw2/integrations/logs/dps-report/types.js';
import type { RecordedLogAction } from '#gw2/integrations/logs/shared/rotation/normalization.js';
import { hasTrait } from '#gw2/platform/builds/selected-traits.js';
import { MESMER_SKILL_IDS as ID, MESMER_TRAIT_IDS as TRAIT } from '#gw2/professions/mesmer/data/ids.js';

const MIRAGE_CLOAK = -17;
const MIRAGE_MIRROR_SHATTER = -67;

/** EI can miss Illusionary Ambush. Only infer endurance spending when the build rules out other cloak sources. */
function canInferDodge(config: Readonly<Record<string, unknown>> | undefined): boolean {
  const skills = config?.selectedSkillIds;
  return (
    Array.isArray(skills) &&
    skills.length > 0 &&
    !skills.includes(ID.ILLUSIONARY_AMBUSH) &&
    !skills.includes(ID.SAND_THROUGH_GLASS) &&
    !hasTrait(config, TRAIT.DUNE_CLOAK) &&
    (hasTrait(config, TRAIT.INFINITE_HORIZON) || hasTrait(config, TRAIT.ELUSIVE_MIND))
  );
}

/** EI's MirageHelper separates mirror shatters from generic cloak gains when it sees the mirror effect. */
export function resolveMirageCloaks(
  actions: readonly RecordedLogAction[],
  player: DpsReportPlayer,
  config: Readonly<Record<string, unknown>> | undefined
): readonly RecordedLogAction[] {
  // A pickup anywhere in this player's report confirms the distinction even when importing a shorter phase.
  const pickups = player.rotation.flatMap((group) => (group.id === MIRAGE_MIRROR_SHATTER ? group.skills : []));

  if (!pickups.length) return actions;

  const inferDodge = canInferDodge(config);
  return actions.flatMap((action) => {
    if (action.rawSkillId === MIRAGE_MIRROR_SHATTER) return [{ ...action, canonicalSkillId: ID.PICK_UP_MIRAGE_MIRROR }];

    if (action.rawSkillId !== MIRAGE_CLOAK) return [action];

    // Preserve both source rows, but never spend endurance for the same pickup.
    if (pickups.some((pickup) => Math.abs(pickup.castTime - action.start) < 10)) return [];

    return inferDodge ? [{ ...action, canonicalSkillId: ID.DODGE_MIRAGE_CLOAK }] : [action];
  });
}
