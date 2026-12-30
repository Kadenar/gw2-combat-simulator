import type { DecodedGw2BuildTemplate } from '@kadenar/gw2-build-calculator/templates';
import { GW2_BUILD_TEMPLATE_PROFESSIONS } from '@kadenar/gw2-build-calculator/templates';

import type { Gw2BuildSpecialization } from '#gw2/platform/builds/types.js';
import { WEAPON } from '#gw2/platform/constants.js';
import { canonicalGw2SkillId } from '#gw2/platform/skills/external-skill-ids.js';
import type { CanonicalCatalog, Skill, SkillId } from '#gw2/platform/skills/types.js';

const SLOT_LAYOUT = Object.freeze([
  { slot: 'Heal', type: 'Heal', paletteIndex: 0 },
  { slot: 'Utility1', type: 'Utility', paletteIndex: 2 },
  { slot: 'Utility2', type: 'Utility', paletteIndex: 4 },
  { slot: 'Utility3', type: 'Utility', paletteIndex: 6 },
  { slot: 'Elite', type: 'Elite', paletteIndex: 8 }
]);

const GW2_BUILD_TEMPLATE_WEAPON_NAMES: Readonly<Record<number, string>> = Object.freeze({
  5: WEAPON.AXE,
  35: WEAPON.LONGBOW,
  47: WEAPON.DAGGER,
  49: WEAPON.FOCUS,
  50: WEAPON.GREATSWORD,
  51: WEAPON.HAMMER,
  53: WEAPON.MACE,
  54: WEAPON.PISTOL,
  85: WEAPON.RIFLE,
  86: WEAPON.SCEPTER,
  87: WEAPON.SHIELD,
  89: WEAPON.STAFF,
  90: WEAPON.SWORD,
  102: WEAPON.TORCH,
  103: WEAPON.WARHORN,
  107: WEAPON.SHORTBOW,
  265: WEAPON.SPEAR
});

export interface ResolvedGw2BuildTemplate {
  readonly professionName: string;
  readonly specializations: readonly Gw2BuildSpecialization[];
  readonly selectedSkillIds: Readonly<Record<string, SkillId | null>>;
  readonly weaponOptions: readonly Gw2BuildTemplateWeaponSet[];
  readonly weapons: Gw2BuildTemplateWeaponSet | null;
  readonly warnings: readonly string[];
}

export type Gw2BuildTemplateWeaponSet = readonly [string, string];

interface Gw2BuildTemplateProfessionIdentity {
  readonly code: number;
  readonly id: string;
  readonly name: string;
}

function selectableCandidates(
  catalog: CanonicalCatalog,
  skillId: number,
  type: string,
  selectedSpecializations: ReadonlySet<string>
): Skill[] {
  return catalog.skills.filter(
    (skill) =>
      Number(skill.loadoutSkillId ?? skill.id) === skillId &&
      skill.type === type &&
      skill.slotSelectable !== false &&
      skill.flipParentId == null &&
      (!skill.specialization || selectedSpecializations.has(skill.specialization))
  );
}

/** Prefer an exact selectable catalog identity when a palette ID has multiple candidates. */
function preferredCandidate(candidates: readonly Skill[], skillId: SkillId): Skill | undefined {
  return candidates.find((skill) => skill.id === skillId) ?? candidates[0];
}

function inferredWeaponOptions(
  catalog: CanonicalCatalog,
  candidates: readonly string[],
  warnings: string[]
): readonly Gw2BuildTemplateWeaponSet[] {
  const options: Gw2BuildTemplateWeaponSet[] = [];
  for (const [mainIndex, main] of candidates.entries()) {
    const wielding = catalog.weaponHands.get(main);

    if (wielding === '2h') {
      options.push(Object.freeze([main, '']));
      continue;
    }

    if (wielding !== 'mh' && wielding !== 'mh+oh') continue;

    const offhands = candidates.filter(
      (weapon, index) => index !== mainIndex && ['oh', 'mh+oh'].includes(catalog.weaponHands.get(weapon) || '')
    );
    for (const offhand of offhands) {
      options.push(Object.freeze([main, offhand]));
    }

    // The game deduplicates repeated weapon types, so one versatile weapon can
    // represent a dual-wielded set such as Pistol/Pistol or Dagger/Dagger.
    if (wielding === 'mh+oh') {
      options.push(Object.freeze([main, main]));
    } else if (!offhands.length) {
      options.push(Object.freeze([main, '']));
    }
  }

  const unique = options.filter(
    (option, index) =>
      options.findIndex((candidate) => candidate[0] === option[0] && candidate[1] === option[1]) === index
  );

  if (!unique.length && candidates.length) {
    warnings.push('No listed weapon can be equipped in the main hand.');
  } else if (unique.length > 1) {
    warnings.push(
      'GW2 build codes store unique weapon types, not exact set pairing. Choose the intended weapon set before applying.'
    );
  }

  return Object.freeze(unique);
}

/**
 * Resolves profession, trait, terrestrial slot, and best-effort primary weapon
 * selections without requiring a live API request.
 */
export function resolveGw2BuildTemplate(
  decoded: DecodedGw2BuildTemplate,
  {
    catalog,
    expectedProfession
  }: { readonly catalog: CanonicalCatalog; readonly expectedProfession: Gw2BuildTemplateProfessionIdentity }
): ResolvedGw2BuildTemplate {
  const professionData = GW2_BUILD_TEMPLATE_PROFESSIONS[decoded.professionCode];

  if (!professionData) {
    throw new Error(`Build template uses unknown profession code ${decoded.professionCode}.`);
  }

  if (decoded.professionCode !== expectedProfession.code) {
    throw new Error(`Build template uses profession code ${decoded.professionCode}, not ${expectedProfession.name}.`);
  }

  const warnings: string[] = [];
  const specializations = decoded.specializations.flatMap((selection) => {
    const specialization = catalog.specializations.find((candidate) => Number(candidate.id) === selection.id);

    if (!specialization) {
      warnings.push(`Unknown specialization ID ${selection.id}.`);
      return [];
    }

    if (selection.traits.includes('0')) {
      warnings.push(`${specialization.name} contains an unselected trait tier.`);
    }

    return [{ name: specialization.name, traits: selection.traits }];
  });
  const selectedSpecializations = new Set(specializations.map((specialization) => specialization.name));
  const paletteMap = new Map(professionData.paletteEntries);
  const selectedSkillIds: Record<string, SkillId | null> = {};
  for (const { slot, type, paletteIndex } of SLOT_LAYOUT) {
    const paletteId = decoded.skillPaletteIds[paletteIndex];

    if (!paletteId) continue;

    const rawSkillId = paletteMap.get(paletteId);

    if (rawSkillId == null) {
      warnings.push(`${slot} uses unknown palette ID ${paletteId}.`);
      continue;
    }

    // Build-template snapshots can retain an older API ID after its simulator record is removed.
    const skillId = canonicalGw2SkillId(rawSkillId);

    const skill = preferredCandidate(selectableCandidates(catalog, skillId, type, selectedSpecializations), skillId);

    if (!skill) {
      warnings.push(`${slot} skill ${skillId} is not implemented.`);
      continue;
    }

    selectedSkillIds[slot] = skill.id;
  }

  const weaponCandidates = decoded.weaponTypeIds.flatMap((weaponId) => {
    const weapon = GW2_BUILD_TEMPLATE_WEAPON_NAMES[weaponId];

    if (weapon) return [weapon];

    warnings.push(`Unknown weapon type ID ${weaponId}.`);
    return [];
  });
  // Resolve decoded candidates into equipable choices for the import preview.
  const weaponOptions = inferredWeaponOptions(catalog, weaponCandidates, warnings);
  const weapons = weaponOptions[0] ?? null;

  if (decoded.skillOverrides.length) {
    warnings.push(
      `${decoded.skillOverrides.length} weapon skill override(s) were decoded but are not applied to equipment.`
    );
  }

  return Object.freeze({
    professionName: expectedProfession.name,
    specializations: Object.freeze(specializations),
    selectedSkillIds: Object.freeze(selectedSkillIds),
    weaponOptions,
    weapons,
    warnings: Object.freeze(warnings)
  });
}
