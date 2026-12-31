/** Share the Ranger combat family and initial state mapping between the site and standalone runs. */
import { bindBuildContext } from '#gw2/build-context/create.js';
import type { BuildContextProfession } from '#gw2/build-context/types.js';
import { resolveSelectedSkillLoadout } from '#gw2/platform/builds/skill-loadout.js';
import { defineNativeCombat } from '#gw2/platform/profession-definition/profession.js';
import { RANGER_ASSUMPTION_CONTROLS } from '#gw2/professions/ranger/build/assumptions.js';
import {
  createRangerBuildDefaults,
  migrateRangerBuild,
  validateRangerBuild
} from '#gw2/professions/ranger/build/build.js';
import { rangerWeaponSkillMatchesSet } from '#gw2/professions/ranger/build/weapon-matching.js';
import { rangerNativeModules } from '#gw2/professions/ranger/catalog.js';
import { RANGER_SKILL_IDS as ID } from '#gw2/professions/ranger/data/ids.js';
import type { RangerCanonicalBuild, RangerConfig } from '#gw2/professions/ranger/types.js';

export { toApplicationBuild } from '#gw2/professions/ranger/build/build.js';

export const combat = defineNativeCombat({
  id: 'ranger',
  name: 'Ranger',
  requireEquippedSlotSkills: true,
  build: {
    createBuildDefaults: createRangerBuildDefaults,
    migrateBuild: migrateRangerBuild,
    validateBuild: validateRangerBuild
  },
  weaponSkillMatchesSet: rangerWeaponSkillMatchesSet,
  modules: rangerNativeModules,
  autoattackChains: {
    overrides: [
      {
        // Entangle restarts the dagger chain even though its roots deal damage after the cast ends.
        id: 'ranger.entangle-resets-dagger-chain',
        chainRootIds: [ID.GROUNDWORK_GOUGE],
        interruptingSkillIds: [ID.ENTANGLE],
        decision: 'reset'
      }
    ]
  }
});

export function bindContext(profession: Pick<BuildContextProfession, 'attributeContributions'>) {
  return bindBuildContext<RangerCanonicalBuild, RangerConfig>(profession)(
    (build) => ({
      initialAstralForce: build.initialAstralForce,
      initialArrows: build.initialArrows,
      selectedPet: build.selectedPet,
      selectedPet2: build.selectedPet2,
      selectedHammerSkillIds: build.selectedHammerSkillIds,
      initialUntamedState: build.initialUntamedState
    }),
    { assumptionControls: RANGER_ASSUMPTION_CONTROLS, resolveSkillLoadout: resolveSelectedSkillLoadout }
  );
}
