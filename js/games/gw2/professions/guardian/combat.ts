/** Share the Guardian combat family and initial state mapping between the site and standalone runs. */
import { bindBuildContext } from '#gw2/build-context/create.js';
import type { BuildContextProfession } from '#gw2/build-context/types.js';
import { resolveSelectedSkillLoadout } from '#gw2/platform/builds/skill-loadout.js';
import { defineNativeCombat } from '#gw2/platform/profession-definition/profession.js';
import {
  createGuardianBuildDefaults,
  migrateGuardianBuild,
  validateGuardianBuild
} from '#gw2/professions/guardian/build/build.js';
import { guardianNativeModules } from '#gw2/professions/guardian/catalog.js';
import { GUARDIAN_SKILL_IDS as ID } from '#gw2/professions/guardian/data/ids.js';
import { guardianJusticeRuntimeHooks } from '#gw2/professions/guardian/justice-preview.js';
import type { GuardianCanonicalBuild, GuardianConfig } from '#gw2/professions/guardian/types.js';

export { toApplicationBuild } from '#gw2/professions/guardian/build/build.js';

export const combat = defineNativeCombat({
  id: 'guardian',
  name: 'Guardian',
  requireEquippedSlotSkills: true,
  build: {
    createBuildDefaults: createGuardianBuildDefaults,
    migrateBuild: migrateGuardianBuild,
    validateBuild: validateGuardianBuild
  },
  modules: guardianNativeModules,
  // Justice preview entries depend on the selected specialization, so the family binds them per runtime.
  runtimeHooks: guardianJusticeRuntimeHooks,
  autoattackChains: {
    overrides: [
      {
        // Torch can coexist only with one-handed roots; two-handed chains must still reset.
        id: 'guardian.zealots-flame-preserves-one-handed-roots',
        chainRootIds: [ID.SWORD_OF_WRATH, ID.TRUE_STRIKE, ID.CORE_CLEAVE],
        interruptingSkillIds: [ID.ZEALOTS_FLAME],
        decision: 'preserve'
      }
    ]
  }
});

export function bindContext(profession: Pick<BuildContextProfession, 'attributeContributions'>) {
  return bindBuildContext<GuardianCanonicalBuild, GuardianConfig>(profession)(
    (build) => ({ initialTomePages: build.initialTomePages }),
    { assumptionControls: [], resolveSkillLoadout: resolveSelectedSkillLoadout }
  );
}
