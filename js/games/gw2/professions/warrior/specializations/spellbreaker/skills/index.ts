/** Explicit PvE skill mechanics owned by the Spellbreaker Warrior module. */
import { COMBO_FIELD } from '#gw2/platform/constants.js';
import { impactEffects } from '#gw2/platform/effects/authoring.js';
import { materializeSkillDefinitions } from '#gw2/platform/skills/compose-definitions.js';
import type { SkillDefinition } from '#gw2/platform/skills/types.js';
import { WARRIOR_SKILL_IDS as ID } from '#gw2/professions/warrior/data/ids.js';
import { SPELLBREAKER_TRAIT_SKILLS } from '#gw2/professions/warrior/specializations/spellbreaker/skills/trait-skills.js';
import type { WarriorSkill } from '#gw2/professions/warrior/types.js';

const SPELLBREAKER_SKILL_MECHANICS: Readonly<Record<number, SkillDefinition<WarriorSkill>>> = {
  [ID.NATURAL_HEALING]: {
    name: 'Natural Healing',
    icon: 'https://render.guildwars2.com/file/91EBFFD7027A5EC7D26B251EEBA9B7AA1D3EAAB8/1770660.png',
    type: 'Heal',
    slot: 'Heal',

    cooldown: 25,
    castTimeMs: 667,
    effects: []
  },
  [ID.BREAK_ENCHANTMENTS]: {
    name: 'Break Enchantments',
    icon: 'https://render.guildwars2.com/file/ECC1B92208E4B7E2B5C41351DF09DBC04894A10C/1770663.png',
    // Two charges share the existing recharge; the boonless target takes the base PvE strike.
    ammo: 2,
    ammoCastLockout: 0,
    type: 'Utility',
    slot: 'Utility',

    cooldown: 15,
    castTimeMs: 600,
    effects: [
      {
        type: 'strike',
        coefficient: 3,
        hits: 1
      }
    ]
  },
  [ID.FULL_COUNTER]: {
    name: 'Full Counter',
    icon: 'https://render.guildwars2.com/file/3C0BDF7FC49ACA29E1ECD66DE880250AA673FD28/1770662.png',
    type: 'Profession',
    slot: 'Profession_2',

    cooldown: 8,
    adrenalineCost: 10,
    burst: true,
    castTimeMs: 1000,
    // The counterattack only occurs after absorbing an incoming attack. The
    // benchmark target never attacks, so activation alone has no effects.
    effects: []
  },
  [ID.WINDS_OF_DISENCHANTMENT]: {
    name: 'Winds of Disenchantment',
    icon: 'https://render.guildwars2.com/file/0C185490CB6D7215360704CA345150D807444968/1770659.png',
    type: 'Elite',
    slot: 'Elite',

    cooldown: 90,
    castTimeMs: 1000,
    comboFields: [
      {
        ownerId: 'warrior',
        fieldType: COMBO_FIELD.LIGHTNING,
        duration: 5,
        startAnchor: 'castEnd'
      }
    ],
    // Targets never carry boons; only the damage pulses and Lightning field have simulated effects.
    effects: impactEffects({ timingAnchor: 'castEnd', timingScale: 'fixed' }, [
      {
        type: 'strike',
        ticks: Array.from({ length: 5 }, (_, index) => ({ atMs: 800 + index * 1000, coefficient: 2.25 / 5 }))
      }
    ])
  }
};

/** One complete module collection includes authored skills, generated attacks, and simulator actions. */
export const SPELLBREAKER_SKILLS = Object.freeze([
  ...materializeSkillDefinitions(SPELLBREAKER_SKILL_MECHANICS),
  ...SPELLBREAKER_TRAIT_SKILLS
]);
