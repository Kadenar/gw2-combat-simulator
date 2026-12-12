/**
 * Hammer weapon-skill mechanics owned by the Weaver module.
 *
 * Weaver occupies the slot-3 hammer position with the "Dual Orbits" family,
 * selected by the unordered pair of attunements held across its two hands;
 * every definition names its pair in `attunement`, and Weaver availability only
 * offers the skill when both of those elements are currently attuned.
 *
 * Each definition declares its two-orb grant. Shared mechanics retain lifetime
 * refresh, modifier reads, and the active-orb availability gate.
 */
import { CONDITION, WEAPON } from '#gw2/platform/constants.js';
import { impactEffects } from '#gw2/platform/effects/authoring.js';
import type { SkillDefinition } from '#gw2/platform/skills/types.js';
import { ELEMENTALIST_SKILL_IDS as ID } from '#gw2/professions/elementalist/data/ids.js';
import type { ElementalistSkill } from '#gw2/professions/elementalist/types.js';

/**
 * Defines one Dual Orbits skill per attunement pair, keyed by skill ID and merged into `WEAVER_SKILL_MECHANICS`.
 * Each skill casts instantly, has an 18 s cooldown, and emits one `field-tick` packet at 1000 ms.
 * Its 0.001 coefficient is a placeholder for delivering conditions. Each element supplies one condition.
 * Fire applies Burning, Water applies Vulnerability, Air applies Weakness, and Earth applies Bleeding.
 */
// Each element's orb delivers one fixed condition duration on contact.
const ORB_CONDITION_DURATION: Readonly<Record<string, number>> = {
  [CONDITION.BURNING]: 0.75,
  [CONDITION.VULNERABILITY]: 6,
  [CONDITION.WEAKNESS]: 1.5,
  [CONDITION.BLEEDING]: 2.5
};

/** Dual orbits differ only by identity, attunement pair, and the two elemental conditions of their contact packet. */
function dualOrbits(
  name: string,
  icon: string,
  attunement: string,
  first: string,
  second: string
): SkillDefinition<ElementalistSkill> {
  return {
    name,
    icon,
    type: 'Weapon',
    slot: 'Weapon_3',
    weapon: WEAPON.HAMMER,
    attunement,

    cooldown: 18,
    skillFamily: 'Weapon skill',
    castTimeMs: 0,
    effects: impactEffects({ atMs: 1000, timingAnchor: 'castStart', timingScale: 'cast' }, [
      { type: 'strike', coefficient: 0.001, damageKind: 'field-tick' },
      { type: 'condition', condition: first, stacks: 1, duration: ORB_CONDITION_DURATION[first] },
      { type: 'condition', condition: second, stacks: 1, duration: ORB_CONDITION_DURATION[second] }
    ]),
    // Create both authored hand elements and refresh the shared orb lifetime.
    orbDuration: 15,
    sideEffects: [{ on: 'castCommit', do: { type: 'elementalist.create-hammer-orbs' } }]
  };
}

// Shared impact timing keeps companion payloads independent and in their authored order.
export const WEAVER_HAMMER_SKILL_MECHANICS: Readonly<Record<number, SkillDefinition<ElementalistSkill>>> = {
  [ID.DUAL_ORBITS_FIRE_AND_WATER]: dualOrbits(
    'Dual Orbits: Fire and Water',
    'https://render.guildwars2.com/file/0B340C7718CE9B08CBB1EEE163F10455E1F96A6C/3098871.png',
    'Fire+Water',
    CONDITION.BURNING,
    CONDITION.VULNERABILITY
  ),
  [ID.DUAL_ORBITS_FIRE_AND_AIR]: dualOrbits(
    'Dual Orbits: Fire and Air',
    'https://render.guildwars2.com/file/D1C0EEFF71955A7512F57C9917077C26EC0BA2C5/3098869.png',
    'Fire+Air',
    CONDITION.BURNING,
    CONDITION.WEAKNESS
  ),
  [ID.DUAL_ORBITS_FIRE_AND_EARTH]: dualOrbits(
    'Dual Orbits: Fire and Earth',
    'https://render.guildwars2.com/file/65EA4B5877B26CF67D7CE1F1910B0A0C4C58CBC5/3098870.png',
    'Fire+Earth',
    CONDITION.BURNING,
    CONDITION.BLEEDING
  ),
  [ID.DUAL_ORBITS_WATER_AND_AIR]: dualOrbits(
    'Dual Orbits: Water and Air',
    'https://render.guildwars2.com/file/F4D9DB65E7250ED9DEB15E61EDE76A4B9D310B03/3098872.png',
    'Air+Water',
    CONDITION.VULNERABILITY,
    CONDITION.WEAKNESS
  ),
  [ID.DUAL_ORBITS_WATER_AND_EARTH]: dualOrbits(
    'Dual Orbits: Water and Earth',
    'https://render.guildwars2.com/file/22A6A8B51B3E68A076F90C2F78BFFE11E65F02A0/3098868.png',
    'Water+Earth',
    CONDITION.BLEEDING,
    CONDITION.VULNERABILITY
  ),
  [ID.DUAL_ORBITS_AIR_AND_EARTH]: dualOrbits(
    'Dual Orbits: Air and Earth',
    'https://render.guildwars2.com/file/404A01282D26575AC694B4B70651010F0AFF03B8/3098867.png',
    'Air+Earth',
    CONDITION.BLEEDING,
    CONDITION.WEAKNESS
  )
};
