import { TRAIT_LINES } from '@kadenar/gw2-build-calculator/traits/necromancer';

import { createNativeModuleData } from '#gw2/platform/profession-definition/assemble-module-catalog.js';
import { defineNativeModule } from '#gw2/platform/profession-definition/profession.js';
import { ritualistSpiritAttributes } from '#gw2/professions/necromancer/specializations/ritualist/attributes.js';
import { RITUALIST_SKILL_FIELDS } from '#gw2/professions/necromancer/specializations/ritualist/catalog-fields.js';
import { ritualistHooks } from '#gw2/professions/necromancer/specializations/ritualist/hooks.js';
import { RITUALIST_METADATA_FIELDS } from '#gw2/professions/necromancer/specializations/ritualist/metadata.js';
import { bindRitualistUi } from '#gw2/professions/necromancer/specializations/ritualist/presentation.js';
import { RITUALIST_SKILLS } from '#gw2/professions/necromancer/specializations/ritualist/skills/index.js';
import { NECROMANCER_RITUALIST_SKILL_FLIPS } from '#gw2/professions/necromancer/specializations/ritualist/skills/skill-flips.js';
import { projectRitualistState, ritualistState } from '#gw2/professions/necromancer/specializations/ritualist/state.js';
import { necromancerRitualistTraits } from '#gw2/professions/necromancer/specializations/ritualist/traits/index.js';
import type { NecromancerSkill } from '#gw2/professions/necromancer/types.js';

export const ritualistModule = defineNativeModule({
  id: 'Ritualist',
  data: createNativeModuleData<NecromancerSkill>({
    id: 'Ritualist',
    traitLines: TRAIT_LINES,
    skillFlips: NECROMANCER_RITUALIST_SKILL_FLIPS,

    skillFields: RITUALIST_SKILL_FIELDS,
    metadataFields: RITUALIST_METADATA_FIELDS,
    skills: RITUALIST_SKILLS
  }),
  // One state factory supplies the live combat owner.
  state: { create: ritualistState.create, project: projectRitualistState },
  traitDefinitions: necromancerRitualistTraits,
  attributes: ritualistSpiritAttributes,
  hooks: ritualistHooks,
  presentation: bindRitualistUi
});
