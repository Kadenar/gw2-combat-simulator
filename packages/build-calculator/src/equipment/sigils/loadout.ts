import type { Equipment } from '../types.js';
import { WEAPON_DATA } from '../weapons/data.js';
import { SIGIL_NAMES, SIGIL_STATS } from './data.js';

/** Only one stacking bonus persists across sets; first equipped set/slot wins when several types are selected. */
export function stackingSigilForBuild(build: Equipment): string | undefined {
  return [build.weapons, build.alternateWeapons]
    .flatMap((weapons, set) =>
      (build.weaponSigils?.[set] || []).filter(
        (_, slot) => weapons?.[slot] || (slot === 1 && WEAPON_DATA[weapons?.[0] || '']?.wielding === '2h')
      )
    )
    .find((name) => SIGIL_STATS[name]?.stackingStats);
}

export const DEFAULT_WEAPON_SIGILS: readonly (readonly string[])[] = Object.freeze([
  Object.freeze(['Force', 'Accuracy']),
  Object.freeze(['Force', 'Accuracy'])
]);

/** Only one stacking sigil fits the build; Slaying and other identical sigils conflict only within a set. */
export function canEquipWeaponSigil(
  weaponSigils: readonly (readonly string[])[],
  setIndex: number,
  slotIndex: number,
  name: string
): boolean {
  return !weaponSigils.some((set, otherSet) =>
    set.some((equipped, otherSlot) => {
      if (otherSet === setIndex && otherSlot === slotIndex) return false;

      if (SIGIL_STATS[name]?.stackingStats && SIGIL_STATS[equipped]?.stackingStats) return true;

      return equipped === name && otherSet === setIndex;
    })
  );
}

/** Normalizes both weapon-set sigil pairs against supported names and fallbacks. */
export function normalizeWeaponSigils(
  value: readonly (readonly string[])[] | null | undefined,
  fallback: readonly (readonly string[])[] = DEFAULT_WEAPON_SIGILS
): string[][] {
  const normalized: string[][] = [[], []];
  // Preserve the first legal selection and replace later conflicts with a legal fallback.
  for (const setIndex of [0, 1]) {
    for (const slotIndex of [0, 1]) {
      normalized[setIndex][slotIndex] = [
        value?.[setIndex]?.[slotIndex],
        fallback[setIndex]?.[slotIndex],
        ...DEFAULT_WEAPON_SIGILS[setIndex],
        ...SIGIL_NAMES
      ].find(
        (name): name is string =>
          typeof name === 'string' &&
          SIGIL_NAMES.includes(name) &&
          canEquipWeaponSigil(normalized, setIndex, slotIndex, name)
      )!;
    }
  }

  return normalized;
}

/** Only equipped sigils contribute. Saved builds receive their defaults during normalization. */
export function weaponSigilsForSet(build: Equipment, setNumber = 1): string[] {
  return (build.weaponSigils?.[setNumber - 1] ?? []).slice(0, 2).filter((name) => SIGIL_NAMES.includes(name));
}
