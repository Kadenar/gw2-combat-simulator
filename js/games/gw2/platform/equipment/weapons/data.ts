/** Combine shared weapon stats with profession-specific hand restrictions. */
import { WEAPON_DATA, type Gw2WeaponDataEntry } from '@kadenar/gw2-build-calculator/equipment';

import type { CanonicalCatalog } from '#gw2/platform/skills/types.js';

function derivedProfessionWielding(catalog: CanonicalCatalog, weapon: string, fallback: string): string {
  const explicit = catalog.weaponHands.get(weapon);

  if (explicit) return explicit;

  if (fallback === '2h' || fallback === '-') return fallback;

  const slots = catalog.skills.filter((skill) => skill.weapon === weapon).map((skill) => String(skill.slot || ''));
  const mainHand = slots.some((slot) => /^Weapon_[1-3]$/.test(slot));
  const offHand = slots.some((slot) => /^Weapon_[4-5]$/.test(slot));

  if (mainHand && offHand) return 'mh+oh';

  if (mainHand) return 'mh';

  if (offHand) return 'oh';

  return fallback;
}

/**
 * Combines shared weapon-family strength with profession-owned availability.
 */
export function createProfessionWeaponData(
  catalog: CanonicalCatalog
): Readonly<Record<string, Readonly<Gw2WeaponDataEntry>>> {
  return Object.freeze(
    Object.fromEntries(
      [...catalog.weapons]
        .filter((name) => WEAPON_DATA[name])
        .map((name) => {
          const shared = WEAPON_DATA[name];
          return [
            name,
            Object.freeze({ ...shared, wielding: derivedProfessionWielding(catalog, name, shared.wielding) })
          ];
        })
    )
  );
}
