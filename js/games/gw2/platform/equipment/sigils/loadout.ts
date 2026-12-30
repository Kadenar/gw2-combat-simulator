import { canEquipWeaponSigil, normalizeWeaponSigils, SIGIL_NAMES } from '@kadenar/gw2-build-calculator/equipment';

import type { Gw2Build } from '#gw2/platform/builds/types.js';
import { CONDITION } from '#gw2/platform/constants.js';
import { SIGIL_DATA } from '#gw2/platform/equipment/sigils/data.js';
import type { Gw2SigilSet } from '#gw2/platform/equipment/sigils/types.js';
import type { Gw2Config } from '#gw2/platform/simulation/config.js';

/** Reads configured sigil modifiers for a one-based weapon set without deciding which set is active. */
export function gw2SigilSet(config: Gw2Config, weaponSet = 1): Gw2SigilSet {
  return config.sigilSets?.[Math.max(1, weaponSet || 1) - 1] || {};
}

/** Resolve the selected build names once per lookup before dispatching ID-based sigil rules. */
export function gw2SigilIds(config: Gw2Config, weaponSet = 1): number[] {
  return (gw2SigilSet(config, weaponSet).names || []).flatMap((name) =>
    SIGIL_DATA[name] ? [SIGIL_DATA[name].id] : []
  );
}

/** Updates one sigil slot while enforcing valid positions and duplicate rules. */
export function setWeaponSigil(build: Gw2Build, setIndex: number, slotIndex: number, name: string): void {
  if (![0, 1].includes(setIndex) || ![0, 1].includes(slotIndex) || !SIGIL_NAMES.includes(name)) {
    return;
  }

  const normalized = normalizeWeaponSigils(build.weaponSigils);
  build.weaponSigils = normalized;
  const sigils = normalized[setIndex];
  const otherSlot = slotIndex === 0 ? 1 : 0;
  const previous = sigils[slotIndex];

  if (sigils[otherSlot] === name) sigils[otherSlot] = previous;

  // Reject conflicting programmatic selections too, preserving the existing same-set slot swap.
  if (!canEquipWeaponSigil(normalized, setIndex, slotIndex, name)) return;

  sigils[slotIndex] = name;
}

interface MutableSigilSet {
  [field: string]: unknown;
  names: string[];
  criticalChanceBonus: number;
  strikeAdd: number;
  strikeMultiplier: number;
  nightStrikeMultiplier: number;
  conditionAdd: number;
  conditionDurationBonus: number;
  conditionDurationBonuses: Record<string, number>;
  boonDurationBonus: number;
}

/** Combines sigil bonuses into additive amounts and separate multiplicative factors for combat queries. */
export function aggregateSigilSet(sigilNames: readonly string[] | null | undefined): Gw2SigilSet {
  const effects: MutableSigilSet = {
    names: [...new Set(sigilNames || [])],
    criticalChanceBonus: 0,
    strikeAdd: 0,
    strikeMultiplier: 1,
    nightStrikeMultiplier: 1,
    conditionAdd: 0,
    conditionDurationBonus: 0,
    conditionDurationBonuses: {},
    boonDurationBonus: 0
  };
  const durationFields: Readonly<Record<string, string>> = {
    bleedingDuration: CONDITION.BLEEDING,
    burningDuration: CONDITION.BURNING,
    poisonDuration: CONDITION.POISONED,
    tormentDuration: CONDITION.TORMENT
  };

  for (const name of new Set(sigilNames || [])) {
    const sigil = SIGIL_DATA[name];

    if (!sigil) continue;

    effects.criticalChanceBonus += sigil.criticalChance || 0;
    effects.strikeAdd += (sigil.strikeDamageA || 0) / 100;
    // Keep multiplicative bonuses outside the additive bucket used by profession modifiers.
    effects.strikeMultiplier *= 1 + (sigil.strikeDamageM || 0) / 100;
    effects.nightStrikeMultiplier *= 1 + (sigil.nightStrikeDamageM || 0) / 100;
    effects.conditionAdd += (sigil.conditionDamageA || 0) / 100;
    effects.conditionDurationBonus += sigil.conditionDuration || 0;
    effects.boonDurationBonus += sigil.boonDuration || 0;
    for (const [field, condition] of Object.entries(durationFields)) {
      const bonus = Number(sigil[field] || 0);

      if (bonus) {
        effects.conditionDurationBonuses[condition] = (effects.conditionDurationBonuses[condition] || 0) + bonus;
      }
    }
  }

  return effects;
}
