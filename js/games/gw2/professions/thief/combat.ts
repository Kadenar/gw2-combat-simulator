/** Share the Thief combat family and initial state mapping between the site and standalone runs. */
import { bindBuildContext } from '#gw2/build-context/create.js';
import type { BuildContextProfession } from '#gw2/build-context/types.js';
import { resolveSelectedSkillLoadout } from '#gw2/platform/builds/skill-loadout.js';
import { defineNativeCombat } from '#gw2/platform/profession-definition/profession.js';
import { createThiefBuildDefaults, migrateThiefBuild, validateThiefBuild } from '#gw2/professions/thief/build/build.js';
import { THIEF_CORE_ASSUMPTION_CONTROLS } from '#gw2/professions/thief/build/core-assumptions.js';
import { thiefWeaponSkillMatchesSet } from '#gw2/professions/thief/build/weapon-matching.js';
import { thiefNativeModules } from '#gw2/professions/thief/catalog.js';
import { thiefVolleyChainOverride } from '#gw2/professions/thief/core/mechanics/axes.js';
import { THIEF_SKILL_IDS as ID } from '#gw2/professions/thief/data/ids.js';
import { thiefFamilyRuntimeHooks } from '#gw2/professions/thief/family-state.js';
import type { ThiefCanonicalBuild, ThiefConfig } from '#gw2/professions/thief/types.js';

export { toApplicationBuild } from '#gw2/professions/thief/build/build.js';

export const combat = defineNativeCombat({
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

export function bindContext(profession: Pick<BuildContextProfession, 'attributeContributions'>) {
  return bindBuildContext<ThiefCanonicalBuild, ThiefConfig>(profession)(
    (build) => ({
      initialInitiative: build.initialInitiative,
      initialSpinningAxes: build.initialSpinningAxes,
      initialPreSteal: build.initialPreSteal,
      initialShadowForce: build.initialShadowForce,
      selectedDodge: build.selectedDodge
    }),
    { assumptionControls: THIEF_CORE_ASSUMPTION_CONTROLS, resolveSkillLoadout: resolveSelectedSkillLoadout }
  );
}
