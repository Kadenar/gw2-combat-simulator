import { TRAIT_LINES } from '@kadenar/gw2-build-calculator/traits/warrior';

import {
  assembleNativeRuntimeCatalog,
  createNativeModuleData,
  getNativeCatalogAssembly
} from '#gw2/platform/profession-definition/assemble-module-catalog.js';
import { defineNativeModule, withNativePresentation } from '#gw2/platform/profession-definition/profession.js';
import { composeRuntimeHooks, type RuntimeHooks } from '#gw2/platform/profession-definition/runtime-hooks.js';
import { compileProfessionRules } from '#gw2/platform/profession-definition/trigger-rules.js';
import { materializeSkillDefinitions } from '#gw2/platform/skills/compose-definitions.js';
import type { Skill, SkillDefinition } from '#gw2/platform/skills/types.js';
import { warriorCatalog, warriorNativeModules } from '#gw2/professions/warrior/catalog.js';
import { combat } from '#gw2/professions/warrior/combat.js';
import { warriorCoreModule } from '#gw2/professions/warrior/core/module.js';
import { warriorProfession } from '#gw2/professions/warrior/profession.js';
import type { WarriorRuntimeState, WarriorSkill } from '#gw2/professions/warrior/types.js';

type Assert<T extends true> = T;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type NotKey<T, K extends PropertyKey> = K extends keyof T ? false : true;

const assembly = getNativeCatalogAssembly(warriorNativeModules);
const runtimeCatalog = assembleNativeRuntimeCatalog([...assembly.fragments.values()]);
const runtime = warriorProfession.runtimeFor({ specialization: 'Bladesworn' });
const resolved = warriorProfession.resolveProfession({ specialization: 'Bladesworn' });

// Supplying Warrior module data also types inline callbacks without parameter annotations or assertions.
defineNativeModule({
  id: 'Core',
  data: createNativeModuleData<WarriorSkill>({ id: 'Core', traitLines: TRAIT_LINES, skills: [] }),
  state: { create: () => ({}) },
  hooks: {
    onCastStart(context, cast) {
      const slash: boolean | undefined = cast.skill.dragonSlash;
      const cost: number | undefined = context.helpers.skillsById.get(cast.skill.id)?.adrenalineCost;
      void [slash, cost];
    }
  }
});

// Presentation receives the same concrete catalog as the combat module.
withNativePresentation(combat, {
  modulePresentations: {
    ...warriorProfession.nativeDefinition.modulePresentations!,
    Core(catalog) {
      const cost: number | undefined = catalog.skills[0]?.adrenalineCost;
      return { cost };
    }
  }
});

// Each composition boundary must preserve the concrete skill type without a cast.
export type WarriorSkillFlowAssertions = [
  Assert<Equal<NonNullable<typeof warriorCoreModule.data.skills>[number], WarriorSkill>>,
  Assert<Equal<(typeof warriorCatalog.skills)[number], WarriorSkill>>,
  Assert<Equal<(typeof warriorProfession.catalog.skills)[number], WarriorSkill>>,
  Assert<Equal<(typeof runtimeCatalog.skills)[number], WarriorSkill>>,
  Assert<Equal<(typeof resolved.catalog.skills)[number], WarriorSkill>>,
  Assert<Equal<(typeof runtime.catalog.skills)[number], WarriorSkill>>,
  Assert<NotKey<Skill, 'dragonSlash'>>,
  // Trait-specific timing belongs to Warrior rather than the shared skill vocabulary.
  Assert<NotKey<Skill, 'dualWieldCastTimeMs'>>,
  Assert<NotKey<Skill, 'dualWieldInterruptCommitMs'>>,
  Assert<NotKey<Skill, 'dualWieldEffectOffsetsMs'>>
];

const hooks: RuntimeHooks<WarriorRuntimeState, WarriorSkill> = {
  onCastStart(context, cast) {
    const slash: boolean | undefined = cast.skill.dragonSlash;
    const cost: number | undefined = context.helpers.skillsById.get(cast.skill.id)?.adrenalineCost;
    const indexed: boolean | undefined = context.helpers.skillsById.get(cast.skill.id)?.burst;
    const listed: boolean | undefined = context.helpers.skills[0]?.gunsaberSkill;
    // @ts-expect-error Warrior flags retain their declared boolean type.
    const invalid: number = cast.skill.dragonSlash;
    void [slash, cost, indexed, listed, invalid];
  },
  sideEffectHandlers: {
    'warrior.typed-skill'(_context, action) {
      const cost: number | undefined = action.skill.adrenalineCost;

      if (action.kind === 'cast') {
        const slash: boolean | undefined = action.cast.skill.dragonSlash;
        void slash;
      }

      void cost;
    }
  }
};

const composed = composeRuntimeHooks([compileProfessionRules(hooks)]);

export type WarriorHookSkillAssertion = Assert<
  Equal<Parameters<NonNullable<typeof composed.onCastStart>>[1]['skill'], WarriorSkill>
>;

const invalidDefinitions: Record<string, SkillDefinition<WarriorSkill>> = {
  1: {
    name: 'Fixture',
    icon: 'fixture.png',
    // @ts-expect-error Warrior authoring must reject the wrong type for a known field.
    adrenalineCost: 'thirty'
  }
};
createNativeModuleData<WarriorSkill>({
  id: 'Core',
  traitLines: TRAIT_LINES,
  skills: materializeSkillDefinitions(invalidDefinitions)
});
