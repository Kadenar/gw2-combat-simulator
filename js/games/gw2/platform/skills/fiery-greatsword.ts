/** Shared Fiery Greatsword attacks use the same payload for conjurers and recipients. */
import { COMBO_FINISHER, CONDITION } from '#gw2/platform/constants.js';
import { conditionTimeline, impactEffects, strikeTimeline } from '#gw2/platform/effects/authoring.js';
import type { Skill, SkillDefinition } from '#gw2/platform/skills/types.js';

export const FIERY_GREATSWORD_IDS = {
  FLAME_WAVE: 5532,
  FIERY_ERUPTION: 5533,
  FIERY_WHIRL: 5697,
  FIERY_RUSH: 5517,
  FIRESTORM: 5531
} as const;
const ID = FIERY_GREATSWORD_IDS;

export const FIERY_GREATSWORD_ATTRIBUTES = { power: 260, conditionDamage: 180 } as const;
const FIERY_WHIRL_HIT_OFFSETS_MS = [280, 400, 520, 640, 760, 880, 1000, 1120] as const;

export const FIERY_GREATSWORD_DEFINITIONS: Readonly<Record<number, Omit<SkillDefinition, 'resource'>>> = {
  // --- Fiery Greatsword (conjure elite) ---------------------------------------
  // Weapon_1 is a single skill that fires four evenly spaced waves rather than a chain.
  [ID.FLAME_WAVE]: {
    name: 'Flame Wave',
    icon: 'https://render.guildwars2.com/file/A1CF7CECF528E094A85D993569CD73B54FAF2C2D/103334.png',
    autoattack: true,
    // Ordinary repeatable attack; excluded from player-input metrics.
    type: 'Weapon',
    slot: 'Weapon_1',
    skillWeapon: 'Fiery Greatsword',

    cooldown: 0,
    skillFamily: 'Weapon skill',
    castTimeMs: 2160,
    effects: [
      {
        type: 'strike',
        weaponStrengthSource: 'equipped',
        ticks: [
          {
            atMs: 360,
            coefficient: 0.65
          }
        ],
        timingAnchor: 'castStart',
        timingScale: 'cast'
      },
      {
        type: 'strike',
        weaponStrengthSource: 'equipped',
        ticks: [
          {
            atMs: 800,
            coefficient: 0.65
          }
        ],
        timingAnchor: 'castStart',
        timingScale: 'cast'
      },
      {
        type: 'strike',
        weaponStrengthSource: 'equipped',
        ticks: [
          {
            atMs: 1240,
            coefficient: 0.65
          }
        ],
        timingAnchor: 'castStart',
        timingScale: 'cast'
      },
      {
        type: 'strike',
        weaponStrengthSource: 'equipped',
        ticks: [
          {
            atMs: 1680,
            coefficient: 0.65
          }
        ],
        timingAnchor: 'castStart',
        timingScale: 'cast'
      }
    ]
  },
  // Condition-only: no strike packet. Six Burning pulses one second apart continue for ~5s past
  // the end of the cast, so the definition's effect timeline outlives its cast lane.
  [ID.FIERY_ERUPTION]: {
    name: 'Fiery Eruption',
    icon: 'https://render.guildwars2.com/file/CC31AFD564F8090A34500C052A66634016F129F0/103335.png',
    type: 'Weapon',
    slot: 'Weapon_2',
    skillWeapon: 'Fiery Greatsword',

    cooldown: 5,
    skillFamily: 'Weapon skill',
    castTimeMs: 720,
    effects: [
      {
        type: 'condition',
        ticks: [
          {
            atMs: 720,
            condition: CONDITION.BURNING,
            stacks: 1,
            duration: 3
          },
          {
            atMs: 1720,
            condition: CONDITION.BURNING,
            stacks: 1,
            duration: 3
          },
          {
            atMs: 2720,
            condition: CONDITION.BURNING,
            stacks: 1,
            duration: 3
          },
          {
            atMs: 3720,
            condition: CONDITION.BURNING,
            stacks: 1,
            duration: 3
          },
          {
            atMs: 4720,
            condition: CONDITION.BURNING,
            stacks: 1,
            duration: 3
          },
          {
            atMs: 5720,
            condition: CONDITION.BURNING,
            stacks: 1,
            duration: 3
          }
        ],
        timingAnchor: 'castStart',
        timingScale: 'cast'
      }
    ]
  },
  [ID.FIERY_WHIRL]: {
    name: 'Fiery Whirl',
    icon: 'https://render.guildwars2.com/file/A0DF63425A55C89E3B96DA571F04B93CE16D7A35/103385.png',

    type: 'Weapon',
    slot: 'Weapon_3',
    skillWeapon: 'Fiery Greatsword',

    cooldown: 5,
    skillFamily: 'Weapon skill',
    // Both hitbox recordings finish the movement at about 1.44 seconds.
    castTimeMs: 1440,
    // Share timing defaults while preserving each packet, effect order, and local schedule.
    effects: impactEffects({ timingAnchor: 'castStart', timingScale: 'cast' }, [
      strikeTimeline(
        FIERY_WHIRL_HIT_OFFSETS_MS.map((atMs) => ({ atMs, coefficient: 0.688 })),
        {
          weaponStrengthSource: 'equipped',
          comboFinishers: [
            {
              ownerId: 'elementalist',
              finisherType: COMBO_FINISHER.WHIRL
            }
          ]
        }
      ),
      conditionTimeline(
        FIERY_WHIRL_HIT_OFFSETS_MS.map((atMs) => ({
          atMs,
          condition: CONDITION.CRIPPLED,
          stacks: 1,
          duration: 3
        }))
      )
    ]),
    effectVariants: [
      {
        when: (runtime) => runtime.combat.targetHitboxSize() === 'small',
        transform: (_runtime, _cast, effects) =>
          effects.map((effect) => {
            if (effect.type === 'strike' && effect.ticks) return { ...effect, ticks: effect.ticks.slice(0, 4) };

            if (effect.type === 'condition' && effect.ticks) return { ...effect, ticks: effect.ticks.slice(0, 4) };

            return effect;
          })
      }
    ]
  },
  [ID.FIERY_RUSH]: {
    name: 'Fiery Rush',
    icon: 'https://render.guildwars2.com/file/D7051607F7726AE1C3E4B80FE7F316244C075C0F/103329.png',
    type: 'Weapon',
    slot: 'Weapon_4',
    skillWeapon: 'Fiery Greatsword',

    cooldown: 10,
    skillFamily: 'Weapon skill',
    castTimeMs: 1280,
    effects: [
      {
        type: 'strike',
        weaponStrengthSource: 'equipped',
        ticks: [
          {
            atMs: 1080,
            coefficient: 2
          }
        ],
        timingAnchor: 'castStart',
        timingScale: 'cast'
      }
    ]
  },
  // Ground field: nine one-second pulses that keep ticking long after the short cast ends.
  [ID.FIRESTORM]: {
    name: 'Firestorm',
    icon: 'https://render.guildwars2.com/file/50A93174F3F9A1042654A7B00F146F31B2FABC09/103333.png',
    type: 'Weapon',
    slot: 'Weapon_5',
    skillWeapon: 'Fiery Greatsword',

    cooldown: 15,
    skillFamily: 'Weapon skill',
    castTimeMs: 760,
    effects: [
      {
        type: 'strike',
        weaponStrengthSource: 'equipped',
        ticks: [520, 1520, 2520, 3520, 4520, 5520, 6520, 7520, 8520].map((atMs) => ({
          atMs,
          coefficient: 0.65
        })),
        timingAnchor: 'castStart',
        timingScale: 'cast'
      }
    ]
  }
};

/** Bundle finishers belong to the wielder, so combo fields and trait reactions use that profession's owner. */
export function createFieryGreatswordSkills(
  ownerId: string
): readonly (Omit<Skill, 'id' | 'resource'> & { readonly id: number })[] {
  return Object.entries(FIERY_GREATSWORD_DEFINITIONS).map(([id, skill]) => ({
    ...skill,
    id: Number(id),
    effects: skill.effects?.map((effect) => ({
      ...effect,
      ...(effect.comboFinishers
        ? { comboFinishers: effect.comboFinishers.map((finisher) => ({ ...finisher, ownerId })) }
        : {})
    }))
  }));
}
