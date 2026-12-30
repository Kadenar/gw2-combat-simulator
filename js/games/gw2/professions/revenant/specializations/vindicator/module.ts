import { TRAIT_LINES } from '@kadenar/gw2-build-calculator/traits/revenant';

import { createNativeModuleData } from '#gw2/platform/profession-definition/assemble-module-catalog.js';
import { defineNativeModule } from '#gw2/platform/profession-definition/profession.js';
import { orderEliteCastRewards } from '#gw2/professions/revenant/core/mechanics/completion.js';
import { REVENANT_SKILL_IDS as ID } from '#gw2/professions/revenant/data/ids.js';
import { vindicatorHooks } from '#gw2/professions/revenant/specializations/vindicator/hooks.js';
import { VINDICATOR_METADATA_FIELDS } from '#gw2/professions/revenant/specializations/vindicator/metadata.js';
import { vindicatorUi } from '#gw2/professions/revenant/specializations/vindicator/presentation.js';
import { VINDICATOR_SKILLS } from '#gw2/professions/revenant/specializations/vindicator/skills/index.js';
import {
  projectVindicatorPlanningState,
  vindicatorState
} from '#gw2/professions/revenant/specializations/vindicator/state.js';
import { traitDefinitions } from '#gw2/professions/revenant/specializations/vindicator/traits/index.js';
import type { RevenantSkill } from '#gw2/professions/revenant/types.js';

// One live declaration owns this slice's transitions; the catalog and modifier formulas remain shared.
export const vindicatorModule = defineNativeModule({
  id: 'Vindicator',
  data: createNativeModuleData<RevenantSkill>({
    metadataFields: VINDICATOR_METADATA_FIELDS,
    id: 'Vindicator',
    traitLines: TRAIT_LINES,
    skillFlips: [{ parentId: ID.URN_OF_SAINT_VIKTOR, followUpId: ID.DROP_URN_OF_SAINT_VIKTOR }],
    skills: VINDICATOR_SKILLS
  }),
  state: { create: vindicatorState.create, project: projectVindicatorPlanningState },
  traitDefinitions,
  // Core traits see the new Alliance faction and Energy Meld's endurance reward.
  hooks: orderEliteCastRewards(vindicatorHooks, ['revenant.alliance-tactics', 'revenant.energy-meld-endurance']),
  presentation: vindicatorUi
});
