import { defineNativeProfession } from '#gw2/platform/profession-definition/profession.js';
import { createThiefBuildDefaults, migrateThiefBuild, validateThiefBuild } from '#gw2/professions/thief/build/build.js';
import { thiefWeaponSkillMatchesSet } from '#gw2/professions/thief/build/weapon-matching.js';
import { thiefNativeModules } from '#gw2/professions/thief/catalog.js';
import { thiefVolleyChainOverride } from '#gw2/professions/thief/core/mechanics/axes.js';
import { THIEF_SKILL_IDS as ID } from '#gw2/professions/thief/data/ids.js';
import { thiefFamilyRuntimeHooks } from '#gw2/professions/thief/family-state.js';

export { thiefCatalog, thiefNativeModules } from '#gw2/professions/thief/catalog.js';

export const thiefProfession = defineNativeProfession({
  id: 'thief',
  name: 'Thief',
  requireEquippedSlotSkills: true,
  build: {
    createBuildDefaults: createThiefBuildDefaults,
    migrateBuild: migrateThiefBuild,
    validateBuild: validateThiefBuild
  },
  modules: thiefNativeModules,
  // Acrobatics and Twin Fangs share one Core replacement so other trait lines retain their declarations.
  runtimeHooks: thiefFamilyRuntimeHooks,
  autoattackChains: {
    overrides: [
      {
        // Scepter keeps its pending bolt when other skills are used between autoattacks.
        id: 'thief.scepter-preserves-chain',
        chainRootIds: [ID.SHADOW_BOLT],
        decision: 'preserve'
      },
      thiefVolleyChainOverride
    ]
  },
  weaponSkillMatchesSet: thiefWeaponSkillMatchesSet
});
