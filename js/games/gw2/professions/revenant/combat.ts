/** Share the Revenant combat family and initial state mapping between the site and standalone runs. */
import { bindBuildContext } from '#gw2/build-context/create.js';
import type { BuildContextProfession } from '#gw2/build-context/types.js';
import { defineNativeCombat } from '#gw2/platform/profession-definition/profession.js';
import { SHARED_SKILL_IDS } from '#gw2/platform/skills/shared-actions.js';
import { REVENANT_ASSUMPTION_CONTROLS } from '#gw2/professions/revenant/build/assumptions.js';
import {
  createRevenantBuildDefaults,
  migrateRevenantBuild,
  validateRevenantBuild
} from '#gw2/professions/revenant/build/build.js';
import { resolveRevenantSkillLoadout } from '#gw2/professions/revenant/build/legend-loadout.js';
import { revenantNativeModules } from '#gw2/professions/revenant/catalog.js';
import { REVENANT_SKILL_IDS as ID } from '#gw2/professions/revenant/data/ids.js';
import type { RevenantCanonicalBuild, RevenantConfig } from '#gw2/professions/revenant/types.js';

export { toApplicationBuild } from '#gw2/professions/revenant/build/build.js';

export const combat = defineNativeCombat({
  id: 'revenant',
  name: 'Revenant',
  build: {
    createBuildDefaults: createRevenantBuildDefaults,
    migrateBuild: migrateRevenantBuild,
    validateBuild: validateRevenantBuild
  },
  modules: revenantNativeModules,
  autoattackChains: {
    overrides: [
      {
        // Shared execution resets on completion or cancellation, leaving airborne autos available until Dodge ends.
        id: 'revenant.dodge-resets',
        interruptingSkillIds: [SHARED_SKILL_IDS.DODGE],
        decision: 'reset'
      },
      { id: 'revenant.beguiling-haze-resets', interruptingSkillIds: [ID.BEGUILING_HAZE], decision: 'reset' },
      { id: 'revenant.citadel-bombardment-resets', interruptingSkillIds: [ID.CITADEL_BOMBARDMENT], decision: 'reset' }
    ]
  }
});

export function bindContext(profession: Pick<BuildContextProfession, 'attributeContributions'>) {
  return bindBuildContext<RevenantCanonicalBuild, RevenantConfig>(profession)(
    (build) => ({
      initialEnergy: build.initialEnergy,
      initialEndurance: build.initialEndurance,
      selectedLegends: build.selectedLegends,
      startingLegend: build.startingLegend
    }),
    { assumptionControls: REVENANT_ASSUMPTION_CONTROLS, resolveSkillLoadout: resolveRevenantSkillLoadout }
  );
}
