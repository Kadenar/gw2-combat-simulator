/** Sample selected signets for both build previews and live queries. */
import type { Gw2AttributeContributionCalculator } from '#gw2/platform/attributes/types.js';
import { ELEMENTALIST_SKILL_IDS as ID } from '#gw2/professions/elementalist/data/ids.js';
import { passiveSkillAttributes } from '#gw2/professions/shared/signets.js';

export const elementalistPassiveAttributes: Gw2AttributeContributionCalculator = (context) => [
  { attributeEffects: [...passiveSkillAttributes(context, ID.SIGNET_OF_FIRE)] }
];
