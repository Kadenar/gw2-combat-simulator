/** Only selected skills have a balance profile in a preview. Sample their readiness at query time. */
import { signetEffects } from '@kadenar/gw2-build-calculator/professions/signets';

import type { Gw2AttributeContext } from '#gw2/platform/attributes/types.js';
import { hasTrait } from '#gw2/platform/builds/selected-traits.js';
import { hasSelectedSkillId } from '#gw2/platform/combat/query/runtime-query.js';
import { balanceNumber, requireSkill } from '#gw2/platform/skills/balance-profiles.js';
import type { SkillId } from '#gw2/platform/skills/types.js';

export function passiveSkillAttributes(
  context: Gw2AttributeContext,
  skillId: SkillId,
  facts?: { shroud: boolean; excludedActor: boolean }
) {
  if (!hasSelectedSkillId(context, skillId)) return [];

  const skill = requireSkill(context.balanceContext.catalog, skillId);
  return signetEffects(skill, {
    ...facts,
    hasTrait: (id) => hasTrait(context, id),
    onCooldown: context.timeline?.skillOnCooldownAt(skillId, context.time),
    attributeMultiplier: (id) => balanceNumber(context.catalog, id, 'attributeMultiplier')
  });
}
