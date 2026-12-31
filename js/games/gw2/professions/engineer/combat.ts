/** Bind Engineer combat and starting resources once for the site and standalone runs. */
import { bindBuildContext } from '#gw2/build-context/create.js';
import type { BuildContextProfession } from '#gw2/build-context/types.js';
import { resolveSelectedSkillLoadout } from '#gw2/platform/builds/skill-loadout.js';
import { defineNativeCombat } from '#gw2/platform/profession-definition/profession.js';
import {
  createEngineerBuildDefaults,
  migrateEngineerBuild,
  validateEngineerBuild
} from '#gw2/professions/engineer/build/build.js';
import { engineerWeaponSkillMatchesSet } from '#gw2/professions/engineer/build/weapon-matching.js';
import { engineerNativeModules } from '#gw2/professions/engineer/catalog.js';
import type { EngineerCanonicalBuild, EngineerConfig } from '#gw2/professions/engineer/types.js';

export { toApplicationBuild } from '#gw2/professions/engineer/build/build.js';

export const combat = defineNativeCombat({
  id: 'engineer',
  name: 'Engineer',
  requireEquippedSlotSkills: true,
  build: {
    createBuildDefaults: createEngineerBuildDefaults,
    migrateBuild: migrateEngineerBuild,
    validateBuild: validateEngineerBuild
  },
  modules: engineerNativeModules,
  weaponSkillMatchesSet: engineerWeaponSkillMatchesSet
});

export function bindContext(profession: Pick<BuildContextProfession, 'attributeContributions'>) {
  return bindBuildContext<EngineerCanonicalBuild, EngineerConfig>(profession)(
    (build) => ({ initialHeat: build.initialHeat, selectedMorphSkillIds: build.selectedMorphSkillIds }),
    { assumptionControls: [], resolveSkillLoadout: resolveSelectedSkillLoadout }
  );
}
