/** Use weapon handedness to choose the correct equipment budget. */
import { weaponStrengthMidpoint, weaponStrengthProfile } from './strength.js';

export interface Gw2WeaponDataEntry {
  readonly wielding: string;
  readonly weaponStrengthProfileId: string;
  readonly weaponStrength: number;
}

// wielding: 'mh' = main-hand only, 'oh' = off-hand only,
//           'mh+oh' = either hand, '2h' = two-handed, '-' = special
function weaponData(wielding: string, weaponStrengthProfileId: string): Readonly<Gw2WeaponDataEntry> {
  const profile = weaponStrengthProfile(weaponStrengthProfileId);
  return Object.freeze({
    wielding,
    weaponStrengthProfileId: profile.id,
    weaponStrength: weaponStrengthMidpoint(profile)
  });
}

export const WEAPON_DATA: Readonly<Record<string, Readonly<Gw2WeaponDataEntry>>> = {
  // Broadly available in either hand; profession catalogs narrow these.
  Axe: weaponData('mh+oh', 'weapon.axe'),
  Dagger: weaponData('mh+oh', 'weapon.dagger'),
  Mace: weaponData('mh+oh', 'weapon.mace'),
  Scepter: weaponData('mh', 'weapon.scepter'),
  // Main-hand or off-hand
  Sword: weaponData('mh+oh', 'weapon.sword'),
  // Off-hand only
  Focus: weaponData('oh', 'weapon.focus'),
  Pistol: weaponData('mh+oh', 'weapon.pistol'),
  Shield: weaponData('oh', 'weapon.shield'),
  Torch: weaponData('oh', 'weapon.torch'),
  Warhorn: weaponData('oh', 'weapon.warhorn'),
  // Two-handed
  Greatsword: weaponData('2h', 'weapon.greatsword'),
  Hammer: weaponData('2h', 'weapon.hammer'),
  Longbow: weaponData('2h', 'weapon.longbow'),
  Rifle: weaponData('2h', 'weapon.rifle'),
  Shortbow: weaponData('2h', 'weapon.shortbow'),
  Spear: weaponData('2h', 'weapon.spear'),
  Staff: weaponData('2h', 'weapon.staff'),
  // Special / internal
  Unequipped: weaponData('-', 'nonweapon.unequipped'),
  'Profession mechanic': weaponData('-', 'nonweapon.profession-mechanic')
};
