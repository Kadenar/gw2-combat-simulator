/** Share the Elementalist combat family and initial state mapping between the site and standalone runs. */
import { bindBuildContext } from '#gw2/build-context/create.js';
import type { BuildContextProfession } from '#gw2/build-context/types.js';
import { resolveSelectedSkillLoadout } from '#gw2/platform/builds/skill-loadout.js';
import { defineNativeCombat } from '#gw2/platform/profession-definition/profession.js';
import { ELEMENTALIST_ASSUMPTION_CONTROLS } from '#gw2/professions/elementalist/build/assumptions.js';
import {
  createElementalistBuildDefaults,
  migrateElementalistBuild,
  validateElementalistBuild
} from '#gw2/professions/elementalist/build/build.js';
import { migrateElementalistStanceRotation } from '#gw2/professions/elementalist/build/primordial-stance-migration.js';
import type { ElementalistCanonicalBuild, ElementalistConfig } from '#gw2/professions/elementalist/build/types.js';
import { elementalistWeaponSkillMatchesSet } from '#gw2/professions/elementalist/build/weapon-matching.js';
import { elementalistNativeModules } from '#gw2/professions/elementalist/catalog.js';
import { ELEMENTALIST_SKILL_IDS as ID } from '#gw2/professions/elementalist/data/ids.js';
import { elementalistAttunementHooks } from '#gw2/professions/elementalist/family-attunements.js';

export { toApplicationBuild } from '#gw2/professions/elementalist/build/build.js';

export const combat = defineNativeCombat({
  id: 'elementalist',
  name: 'Elementalist',
  build: {
    createBuildDefaults: createElementalistBuildDefaults,
    migrateBuild: migrateElementalistBuild,
    migrateRotation: migrateElementalistStanceRotation,
    validateBuild: validateElementalistBuild
  },
  modules: elementalistNativeModules,
  runtimeHooks: elementalistAttunementHooks,
  weaponSkillMatchesSet: elementalistWeaponSkillMatchesSet,
  autoattackChains: {
    // Elementalist's explicit exceptions run before the shared damage-timing rule.
    overrides: [
      {
        // Aerial Agility is a timed slot-three flip, not an autoattack; only its
        // own expiry task closes the follow-up window during ordinary combat.
        id: 'elementalist.aerial-agility-flip-persists',
        chainRootIds: [ID.AERIAL_AGILITY],
        decision: 'preserve'
      },
      {
        id: 'elementalist.ride-the-lightning-preserves-sword',
        chainRootIds: [ID.FIRE_STRIKE, ID.SEICHE, ID.CHARGED_STRIKE, ID.CRYSTAL_SLASH],
        interruptingSkillIds: [ID.RIDE_THE_LIGHTNING],
        decision: 'preserve'
      }
    ]
  }
});

export function bindContext(profession: Pick<BuildContextProfession, 'attributeContributions'>) {
  return bindBuildContext<ElementalistCanonicalBuild, ElementalistConfig>(profession)(
    (build) => ({
      startAttunement: build.startAttunement,
      secondaryAttunement: build.secondaryAttunement,
      initialCatalystEnergy: build.initialCatalystEnergy,
      evokerElement: build.evokerElement,
      initialEvokerCharges: build.initialEvokerCharges,
      initialEvokerEmpowered: build.initialEvokerEmpowered,
      pistolBullets: build.pistolBullets
    }),
    { assumptionControls: ELEMENTALIST_ASSUMPTION_CONTROLS, resolveSkillLoadout: resolveSelectedSkillLoadout }
  );
}
