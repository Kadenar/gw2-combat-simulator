/** Share the Mesmer combat family and initial state mapping between the site and standalone runs. */
import { bindBuildContext } from '#gw2/build-context/create.js';
import type { BuildContextProfession } from '#gw2/build-context/types.js';
import { resolveSelectedSkillLoadout } from '#gw2/platform/builds/skill-loadout.js';
import { defineNativeCombat } from '#gw2/platform/profession-definition/profession.js';
import {
  createMesmerBuildDefaults,
  migrateMesmerBuild,
  validateMesmerBuild
} from '#gw2/professions/mesmer/build/build.js';
import { mesmerWeaponSkillMatchesSet } from '#gw2/professions/mesmer/build/weapon-matching.js';
import { mesmerNativeModules } from '#gw2/professions/mesmer/catalog.js';
import { MESMER_SKILL_IDS as ID } from '#gw2/professions/mesmer/data/ids.js';
import type { MesmerCanonicalBuild, MesmerConfig } from '#gw2/professions/mesmer/types.js';

export { toApplicationBuild } from '#gw2/professions/mesmer/build/build.js';

export const combat = defineNativeCombat({
  id: 'mesmer',
  name: 'Mesmer',
  requireEquippedSlotSkills: true,
  build: {
    createBuildDefaults: createMesmerBuildDefaults,
    migrateBuild: migrateMesmerBuild,
    validateBuild: validateMesmerBuild
  },
  modules: mesmerNativeModules,
  weaponSkillMatchesSet: mesmerWeaponSkillMatchesSet,
  autoattackChains: {
    // Mesmer roots have different persistence contracts; each
    // override is evaluated against the pending root instead of the profession globally.
    overrides: [
      {
        id: 'mesmer.ether-bolt-preserves-intervening-skills',
        chainRootIds: [ID.ETHER_BOLT],
        // Intervening skills never reset scepter progress, regardless of their type, damage, or cast length.
        decision: 'preserve'
      },
      {
        id: 'mesmer.long-nonweapon-casts-reset',
        when: ({ interruptingSkill }) =>
          interruptingSkill.type !== 'Weapon' &&
          (interruptingSkill.castTimeMs ?? 0) > 400 &&
          interruptingSkill.rechargeAnchor !== 'castStart',
        decision: 'reset'
      }
    ]
  }
});

export function bindContext(profession: Pick<BuildContextProfession, 'attributeContributions'>) {
  return bindBuildContext<MesmerCanonicalBuild, MesmerConfig>(profession)(
    (build, specialization) => ({
      initialResource: specialization === 'Virtuoso' || specialization === 'Troubadour' ? build.initialResource : 0
    }),
    { assumptionControls: [], resolveSkillLoadout: resolveSelectedSkillLoadout }
  );
}
