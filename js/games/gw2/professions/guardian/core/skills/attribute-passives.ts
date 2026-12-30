/** Sample selected signets for both build previews and live queries. */
import type { Gw2AttributeContributionCalculator } from '#gw2/platform/attributes/types.js';
import { GUARDIAN_SKILL_IDS as ID } from '#gw2/professions/guardian/data/ids.js';
import { passiveSkillAttributes } from '#gw2/professions/shared/signets.js';

export const guardianPassiveAttributes: Gw2AttributeContributionCalculator = (context) => [
  {
    attributeEffects: [
      ...passiveSkillAttributes(context, ID.BANE_SIGNET),
      ...passiveSkillAttributes(context, ID.SIGNET_OF_WRATH)
    ]
  }
];
