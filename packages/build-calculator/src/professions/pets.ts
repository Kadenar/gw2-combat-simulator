import type { Gw2NumericStatKey } from '../attributes/types.js';

// Archetype bonuses are fixed merge rules shared by preview and combat.
const ARCHETYPE_ATTRIBUTES: Readonly<Record<string, Readonly<Partial<Record<Gw2NumericStatKey, number>>>>> =
  Object.freeze({
    Stout: Object.freeze({ toughness: 200, vitality: 100 }),
    Deadly: Object.freeze({ conditionDamage: 150, precision: 100 }),
    Versatile: Object.freeze({ vitality: 200, concentration: 225 }),
    Ferocious: Object.freeze({ power: 150, ferocity: 100 }),
    Supportive: Object.freeze({ vitality: 100 })
  });

/** The active pet selects its fixed bonus; an unknown archetype supplies no attributes. */
export function soulbeastArchetypeAttributes(archetype: string): Readonly<Partial<Record<Gw2NumericStatKey, number>>> {
  return Object.hasOwn(ARCHETYPE_ATTRIBUTES, archetype) ? ARCHETYPE_ATTRIBUTES[archetype] : {};
}

/** Build defaults and stale-selection fallbacks share one starting pet per slot. */
export const RANGER_DEFAULT_PET_NAMES = Object.freeze(['Pig', 'Lynx'] as const);

/** The same pet identities select Beastmode attributes in both consumers. */
export const RANGER_PET_IDENTITIES = {
  1: { id: 1, name: 'Jungle Stalker', archetype: 'Supportive' },
  2: { id: 2, name: 'Boar', archetype: 'Versatile' },
  3: { id: 3, name: 'Lynx', archetype: 'Deadly' },
  4: { id: 4, name: 'Krytan Drakehound', archetype: 'Versatile' },
  5: { id: 5, name: 'Brown Bear', archetype: 'Supportive' },
  6: { id: 6, name: 'Carrion Devourer', archetype: 'Deadly' },
  7: { id: 7, name: 'Salamander Drake', archetype: 'Deadly' },
  8: { id: 8, name: 'Alpine Wolf', archetype: 'Stout' },
  9: { id: 9, name: 'Snow Leopard', archetype: 'Stout' },
  10: { id: 10, name: 'Raven', archetype: 'Versatile' },
  11: { id: 11, name: 'Jaguar', archetype: 'Versatile' },
  12: { id: 12, name: 'Marsh Drake', archetype: 'Supportive' },
  13: { id: 13, name: 'Blue Moa', archetype: 'Stout' },
  15: { id: 15, name: 'Pink Moa', archetype: 'Versatile' },
  16: { id: 16, name: 'Black Moa', archetype: 'Versatile' },
  17: { id: 17, name: 'Red Moa', archetype: 'Ferocious' },
  18: { id: 18, name: 'Ice Drake', archetype: 'Stout' },
  19: { id: 19, name: 'River Drake', archetype: 'Ferocious' },
  20: { id: 20, name: 'Murellow', archetype: 'Deadly' },
  22: { id: 22, name: 'Fern Hound', archetype: 'Supportive' },
  23: { id: 23, name: 'Black Bear', archetype: 'Stout' },
  24: { id: 24, name: 'Polar Bear', archetype: 'Versatile' },
  25: { id: 25, name: 'Arctodus', archetype: 'Ferocious' },
  26: { id: 26, name: 'Whiptail Devourer', archetype: 'Versatile' },
  27: { id: 27, name: 'Lashtail Devourer', archetype: 'Ferocious' },
  28: { id: 28, name: 'Hyena', archetype: 'Ferocious' },
  29: { id: 29, name: 'Wolf', archetype: 'Deadly' },
  30: { id: 30, name: 'Owl', archetype: 'Supportive' },
  31: { id: 31, name: 'Eagle', archetype: 'Ferocious' },
  32: { id: 32, name: 'White Raven', archetype: 'Versatile' },
  33: { id: 33, name: 'Forest Spider', archetype: 'Deadly' },
  34: { id: 34, name: 'Jungle Spider', archetype: 'Versatile' },
  35: { id: 35, name: 'Cave Spider', archetype: 'Ferocious' },
  36: { id: 36, name: 'Black Widow Spider', archetype: 'Versatile' },
  37: { id: 37, name: 'Warthog', archetype: 'Deadly' },
  38: { id: 38, name: 'Siamoth', archetype: 'Stout' },
  39: { id: 39, name: 'Pig', archetype: 'Ferocious' },
  44: { id: 44, name: 'Hawk', archetype: 'Deadly' },
  45: { id: 45, name: 'Reef Drake', archetype: 'Versatile' },
  46: { id: 46, name: 'Smokescale', archetype: 'Ferocious' },
  47: { id: 47, name: 'Tiger', archetype: 'Ferocious' },
  48: { id: 48, name: 'Electric Wyvern', archetype: 'Versatile' },
  51: { id: 51, name: 'Fire Wyvern', archetype: 'Deadly' },
  52: { id: 52, name: 'Bristleback', archetype: 'Deadly' },
  54: { id: 54, name: 'Cheetah', archetype: 'Versatile' },
  55: { id: 55, name: 'Sand Lion', archetype: 'Ferocious' },
  57: { id: 57, name: 'Jacaranda', archetype: 'Supportive' },
  59: { id: 59, name: 'Rock Gazelle', archetype: 'Ferocious' },
  61: { id: 61, name: 'Fanged Iboga', archetype: 'Deadly' },
  63: { id: 63, name: 'White Tiger', archetype: 'Stout' },
  64: { id: 64, name: 'Wallow', archetype: 'Supportive' },
  65: { id: 65, name: 'Phoenix', archetype: 'Ferocious' },
  66: { id: 66, name: 'Siege Turtle', archetype: 'Supportive' },
  67: { id: 67, name: 'Aether Hunter', archetype: 'Versatile' },
  68: { id: 68, name: 'Sky-Chak Striker', archetype: 'Ferocious' },
  69: { id: 69, name: 'Spinegazer', archetype: 'Deadly' },
  70: { id: 70, name: 'Warclaw', archetype: 'Ferocious' },
  71: { id: 71, name: 'Janthiri Bee', archetype: 'Deadly' },
  72: { id: 72, name: 'Raptor Swiftwing', archetype: 'Versatile' },
  73: { id: 73, name: 'River Otter', archetype: 'Supportive' }
} as const;
