/** Rotation grants retain their own lifetimes without replacing equipped relics or food. */
import { NOURISHMENT_ICON } from '#gw2/platform/equipment/consumables/food.js';
import { RELIC_DATA } from '#gw2/platform/equipment/relics/data.js';
import { SIGIL_DATA } from '#gw2/platform/equipment/sigils/data.js';

// Cerus prepares a summoned eye rather than a buff, so it has no buff kind and its duration is the eye's lifetime.
export const PRECAST_EFFECTS = {
  Brawler: { name: 'Relic of the Brawler', kind: 'relic-brawler', duration: 4, ...RELIC_DATA.Brawler },
  Director: { name: 'Relic of the Director', kind: 'relic-director', duration: 6, ...RELIC_DATA.Director },
  'Mount Balrior': {
    name: 'Relic of Mount Balrior',
    kind: 'relic-mount-balrior',
    duration: 6,
    ...RELIC_DATA['Mount Balrior']
  },
  Vass: { name: 'Relic of Vass', kind: 'relic-vass', duration: 10, ...RELIC_DATA.Vass },
  Cerus: { name: 'Relic of Cerus', duration: 7.44, ...RELIC_DATA.Cerus },
  Claw: { name: 'Relic of the Claw', kind: 'relic-claw', duration: 8, ...RELIC_DATA.Claw },
  Fireworks: { name: 'Relic of Fireworks', kind: 'relic-fireworks', duration: 6, ...RELIC_DATA.Fireworks }
} as const;

export type PrecastRelic = keyof typeof PRECAST_EFFECTS;

// Only the earned on-kill bonus survives a food swap; ordinary food stats remain with the equipped food.
export const FOOD_BUFFS = {
  'dragons-breath-bun': { name: "Dragon's Breath Bun", duration: 30, icon: NOURISHMENT_ICON, stats: { power: 200 } },
  'steamed-red-dumpling': {
    name: 'Steamed Red Dumpling',
    duration: 30,
    icon: NOURISHMENT_ICON,
    stats: { power: 200, conditionDamage: 140 }
  },
  'block-of-tofu': {
    name: 'Block of Tofu',
    duration: 30,
    icon: NOURISHMENT_ICON,
    stats: { power: 100, ferocity: 100 }
  },
  'jerk-poultry-flatbread-sandwich': {
    name: 'Jerk Poultry Flatbread Sandwich',
    duration: 30,
    icon: NOURISHMENT_ICON,
    stats: { power: 150, vitality: 150 }
  }
} as const;

// An ally's fire field is a combo field rather than a buff; its duration is the field's remaining lifetime.
// Sigil of Frenzy stands for a kill. It is instant, so its zero duration hides the lifetime editor, and it is offered
// only while the active weapon set carries its required sigil.
export const ROTATION_BUFFS = {
  'ally-fire-field': {
    name: 'Ally Fire Field',
    duration: 10,
    icon: 'https://render.guildwars2.com/file/646CD9EA044A959A0A0D6143B29707EADB31B2B9/103675.png'
  },
  'sigil-of-frenzy': {
    name: 'Sigil of Frenzy',
    duration: 0,
    requiredSigil: 'Frenzy',
    icon: SIGIL_DATA.Frenzy.icon
  },
  'fiery-greatsword': {
    name: 'Shared Fiery Greatsword',
    duration: 30,
    icon: 'https://render.guildwars2.com/file/EEDA0B1847077DE93DBB0575D44BE0615FBCE728/103328.png'
  },
  ...FOOD_BUFFS
} as const;

export type RotationBuff = keyof typeof ROTATION_BUFFS;

/** Narrow external effect identifiers before indexing the supported rotation buffs. */
export function isRotationBuff(value: unknown): value is RotationBuff {
  return typeof value === 'string' && Object.hasOwn(ROTATION_BUFFS, value);
}

/** A buff that names a required sigil is offered and executed only while the active set carries that sigil. */
export function rotationBuffEquipped(buff: RotationBuff, activeSetSigils: readonly string[]): boolean {
  const definition = ROTATION_BUFFS[buff];
  return !('requiredSigil' in definition) || activeSetSigils.includes(definition.requiredSigil);
}

export const SHARED_FGS_KIND = 'shared-fiery-greatsword';

export const foodBuffKind = (id: string): string => `food-proc-${id}`;
