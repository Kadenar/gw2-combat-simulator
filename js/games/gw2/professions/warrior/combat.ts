/** Share the Warrior combat family and initial state mapping between the site and standalone runs. */
import { bindBuildContext } from '#gw2/build-context/create.js';
import type { BuildContextProfession } from '#gw2/build-context/types.js';
import { resolveSelectedSkillLoadout } from '#gw2/platform/builds/skill-loadout.js';
import { defineNativeCombat } from '#gw2/platform/profession-definition/profession.js';
import type { Gw2Config } from '#gw2/platform/simulation/config.js';
import {
  createWarriorBuildDefaults,
  migrateWarriorBuild,
  validateWarriorBuild
} from '#gw2/professions/warrior/build/build.js';
import { warriorNativeModules } from '#gw2/professions/warrior/catalog.js';
import type { WarriorCanonicalBuild } from '#gw2/professions/warrior/types.js';

export { toApplicationBuild } from '#gw2/professions/warrior/build/build.js';

export const combat = defineNativeCombat({
  id: 'warrior',
  name: 'Warrior',
  requireEquippedSlotSkills: true,
  build: {
    createBuildDefaults: createWarriorBuildDefaults,
    migrateBuild: migrateWarriorBuild,
    validateBuild: validateWarriorBuild
  },
  modules: warriorNativeModules
});

export function bindContext(profession: Pick<BuildContextProfession, 'attributeContributions'>) {
  return bindBuildContext<WarriorCanonicalBuild, Gw2Config>(profession)(
    (build) => ({ initialResource: build.initialResource }),
    { assumptionControls: [], resolveSkillLoadout: resolveSelectedSkillLoadout }
  );
}
