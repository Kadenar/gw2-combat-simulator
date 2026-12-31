/** Share the Necromancer combat family and initial state mapping between the site and standalone runs. */
import { bindBuildContext } from '#gw2/build-context/create.js';
import type { BuildContextProfession } from '#gw2/build-context/types.js';
import { resolveSelectedSkillLoadout } from '#gw2/platform/builds/skill-loadout.js';
import { defineNativeCombat } from '#gw2/platform/profession-definition/profession.js';
import {
  createNecromancerBuildDefaults,
  migrateNecromancerBuild,
  validateNecromancerBuild
} from '#gw2/professions/necromancer/build/build.js';
import { necromancerNativeModules } from '#gw2/professions/necromancer/catalog.js';
import { NECROMANCER_SKILL_IDS as ID } from '#gw2/professions/necromancer/data/ids.js';
import type {
  NecromancerCanonicalBuild,
  NecromancerConfig,
  NecromancerSkill
} from '#gw2/professions/necromancer/types.js';

export { toApplicationBuild } from '#gw2/professions/necromancer/build/build.js';

export const combat = defineNativeCombat({
  id: 'necromancer',
  name: 'Necromancer',
  requireEquippedSlotSkills: true,
  build: {
    createBuildDefaults: createNecromancerBuildDefaults,
    migrateBuild: migrateNecromancerBuild,
    validateBuild: validateNecromancerBuild
  },
  modules: necromancerNativeModules,
  autoattackChains: {
    overrides: [
      {
        // Sword retains its pending projectile step across other weapon casts only.
        id: 'necromancer.weapon-skills-preserve-sword',
        chainRootIds: [ID.ENERVATION_BLADE],
        when: ({ interruptingSkill }) => interruptingSkill.type === 'Weapon',
        decision: 'preserve'
      },
      {
        // Entering or leaving shroud resets weapon-chain state even without a direct damage packet.
        id: 'necromancer.form-casts-reset',
        when: ({ interruptingSkill }) => {
          const skill: NecromancerSkill = interruptingSkill;
          return Boolean(skill.shroud || skill.shroudEntry || skill.shroudExit);
        },
        decision: 'reset'
      }
    ]
  }
});

export function bindContext(profession: Pick<BuildContextProfession, 'attributeContributions'>) {
  return bindBuildContext<NecromancerCanonicalBuild, NecromancerConfig>(profession)(
    (build) => ({
      initialResource: build.initialResource,
      initialBlight: build.initialBlight,
      initialCascadingCorruptionStacks: build.initialCascadingCorruptionStacks
    }),
    { assumptionControls: [], resolveSkillLoadout: resolveSelectedSkillLoadout }
  );
}
