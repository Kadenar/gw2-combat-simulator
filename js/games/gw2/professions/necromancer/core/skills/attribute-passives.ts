import type { Gw2AttributeContributionCalculator } from '#gw2/platform/attributes/types.js';
import { readProfessionCoreState } from '#gw2/platform/profession-definition/state.js';
import { playerModifierContext } from '#gw2/professions/necromancer/core/skills/slot-skills.js';
import type { NecromancerCoreState } from '#gw2/professions/necromancer/core/state.js';
import { NECROMANCER_SKILL_IDS as ID } from '#gw2/professions/necromancer/data/ids.js';
import { passiveSkillAttributes } from '#gw2/professions/shared/signets.js';

/** Selected skill passives use the same readiness and tuning for build previews and live attribute queries. */
export const necromancerPassiveAttributes: Gw2AttributeContributionCalculator = (context) => [
  {
    attributeEffects: [
      ...passiveSkillAttributes(context, ID.SIGNET_OF_SPITE, {
        excludedActor: !playerModifierContext(context),
        shroud: !!readProfessionCoreState<NecromancerCoreState>(context.runtime?.profession).activeShroud
      })
    ]
  }
];
