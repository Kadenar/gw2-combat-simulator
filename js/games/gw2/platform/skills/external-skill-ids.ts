import type { SkillId } from '#gw2/platform/skills/types.js';

/** Verified external skill IDs that represent an existing canonical simulator skill. */
export const GW2_SKILL_ID_ALIASES: Readonly<Record<number, number>> = Object.freeze({
  // Warrior
  14422: 14353, // Eviscerate
  14425: 14414, // Skull Crack
  14473: 14396, // Kill Shot
  14474: 14396, // Kill Shot
  14475: 14396, // Kill Shot
  42041: 14396, // Kill Shot
  14512: 14387, // Earthshaker
  14520: 14506, // Combustive Shot
  14545: 14375, // Arcing Slice
  30435: 30185, // Berserk
  // Burst log variants share one input and cooldown; accepted adrenaline selects the tier.
  40601: 14387, // Earthshaker
  41110: 14414, // Skull Crack
  42707: 14375, // Arcing Slice
  42803: 14506, // Combustive Shot
  43566: 14353, // Eviscerate
  69297: 45252, // Breaching Strike
  69433: 45252, // Breaching Strike
  72029: 71932, // Path to Victory
  71922: 71932, // Path to Victory
  71950: 71932, // Path to Victory
  72089: 71932, // Path to Victory
  72911: 73024, // Harrier's Toss
  73006: 73024, // Harrier's Toss
  73014: 73024, // Harrier's Toss
  73042: 73024, // Harrier's Toss
  80252: 80203, // Bloodthirster
  80263: 80203, // Bloodthirster

  // Guardian
  9268: 9118, // Virtue of Courage
  9250: 9120, // Virtue of Resolve
  46170: 9125, // Hammer of Wisdom
  68666: 9154, // Renewed Focus
  44846: 9168, // Sword of Justice
  68670: 29965, // Feel My Wrath
  68686: 30273, // Dragon's Maw
  68648: 41780, // Tome of Resolve
  68650: 42259, // Tome of Courage
  68647: 44364, // Tome of Justice
  62532: 62648, // Crashing Courage
  78770: 78358, // Radiant Courage
  78604: 78514, // Radiant Resolve

  // Engineer
  // Combat logs and saved builds can identify a protocol by any of its three button IDs.
  77103: 76568, // Shred
  76866: 76568, // Shred
  76927: 76693, // Demolish
  76954: 76693, // Demolish
  76806: 76705, // Obliterate
  76901: 76705, // Obliterate
  77005: 76815, // Pierce
  77015: 76815, // Pierce
  77163: 76640, // Thorns
  77104: 76640, // Thorns
  76798: 76713, // Cleanse
  77285: 76713, // Cleanse
  77203: 76959, // Protect
  77358: 76959, // Protect
  30881: 21659, // A.E.D.
  // Function Gyro variants share the F5 mechanics, trait effects, and charge pool.
  56921: 56920, // Function Gyro (tool belt skill)
  72103: 56920, // Function Gyro (at your location)
  72114: 56920, // Function Gyro (at the specified point)

  // Thief
  80278: 40436, // Death's Advance
  76744: 77230, // Canach-Coin Toss

  // Necromancer
  42297: 44946, // Manifest Sand Shade
  46473: 44946, // Manifest Sand Shade
  46474: 44946, // Manifest Sand Shade

  // Revenant
  // Energy Meld log variants use one input and cooldown.
  72058: 62757, // Energy Meld
  // Cosmic Wisdom button identities use the same skill and cooldown; form hooks supply the altered costs.
  78505: 27322, // Pain Absorption
  78587: 27505, // Banish Enchantment
  78681: 28219, // Empowering Misery
  29082: 27025, // Natural Harmony
  29114: 27356, // Energy Expulsion
  29197: 27715, // Purifying Essence
  46409: 41858, // Legendary Renegade Stance
  77159: 77141 // Beguiling Haze (terrestrial follow-up)
});

/** Canonicalizes reviewed compatibility IDs at input boundaries while leaving every other ID unchanged. */
export function canonicalGw2SkillId(skillId: number): number;

export function canonicalGw2SkillId(skillId: SkillId): SkillId;

export function canonicalGw2SkillId(skillId: SkillId): SkillId {
  return typeof skillId === 'number' ? (GW2_SKILL_ID_ALIASES[skillId] ?? skillId) : skillId;
}
