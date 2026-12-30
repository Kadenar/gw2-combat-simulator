/** Calculate the level-80 build panel from editor selections without loading a combat catalog. */
import {
  applyFractalAttributes,
  attributeSeedFromCommon,
  attributeTotals,
  calculateCommonAttributes,
  finalizeAttributes,
  grants,
  validateFractalBuffs,
  type AttributeFacts,
  type AttributeRule,
  type FractalBuffs,
  type Gw2AttributeContributions
} from './attributes/index.js';
import { normalizeInfusions } from './equipment/gear/infusions.js';
import type { Equipment } from './equipment/types.js';
import { elementalistAttributes } from './professions/elementalist.js';
import { engineerAttributes } from './professions/engineer.js';
import { guardianAttributes } from './professions/guardian.js';
import { mesmerAttributes } from './professions/mesmer.js';
import { necromancerAttributes } from './professions/necromancer.js';
import { RANGER_DEFAULT_PET_NAMES, RANGER_PET_IDENTITIES, soulbeastArchetypeAttributes } from './professions/pets.js';
import { rangerAttributes } from './professions/ranger.js';
import { revenantAttributes } from './professions/revenant.js';
import {
  elementalistSignets,
  guardianSignets,
  mesmerSignets,
  necromancerSignets,
  rangerSignets,
  signetEffects,
  thiefSignets,
  warriorSignets
} from './professions/signets.js';
import { thiefAttributes } from './professions/thief.js';
import { warriorAttributes } from './professions/warrior.js';
import { TRAIT_LINES as elementalistTraits } from './traits/elementalist.js';
import { TRAIT_LINES as engineerTraits } from './traits/engineer.js';
import { TRAIT_LINES as guardianTraits } from './traits/guardian.js';
import { selectTraits, type Gw2SpecializationData, type ProfessionTraitSelection } from './traits/index.js';
import { TRAIT_LINES as mesmerTraits } from './traits/mesmer.js';
import { TRAIT_LINES as necromancerTraits } from './traits/necromancer.js';
import { TRAIT_LINES as rangerTraits } from './traits/ranger.js';
import { TRAIT_LINES as revenantTraits } from './traits/revenant.js';
import { TRAIT_LINES as thiefTraits } from './traits/thief.js';
import { TRAIT_LINES as warriorTraits } from './traits/warrior.js';

interface Passive {
  readonly id: number;
  readonly attributeBonuses: Readonly<Record<string, number>>;
}

function profession(
  lines: readonly Gw2SpecializationData[],
  rules: Readonly<Record<string, AttributeRule>>,
  signets: Readonly<Record<string, Passive>> = {}
) {
  return {
    lines,
    rules: new Map(Object.values(rules).map((rule) => [rule.id, rule])),
    signets: new Map(Object.values(signets).map((skill) => [skill.id, skill]))
  };
}

const professions = {
  elementalist: profession(elementalistTraits, elementalistAttributes, elementalistSignets),
  engineer: profession(engineerTraits, engineerAttributes),
  guardian: profession(guardianTraits, guardianAttributes, guardianSignets),
  mesmer: profession(mesmerTraits, mesmerAttributes, mesmerSignets),
  necromancer: profession(necromancerTraits, necromancerAttributes, necromancerSignets),
  ranger: profession(rangerTraits, rangerAttributes, rangerSignets),
  revenant: profession(revenantTraits, revenantAttributes),
  thief: profession(thiefTraits, thiefAttributes, thiefSignets),
  warrior: profession(warriorTraits, warriorAttributes, warriorSignets)
};

export type Profession = keyof typeof professions;

export interface AttributeBuild {
  readonly profession: Profession;
  readonly equipment: Equipment;
  readonly specializations?: readonly ProfessionTraitSelection[];
  readonly selectedSkillIds?: Readonly<
    Partial<Record<'Heal' | 'Utility1' | 'Utility2' | 'Utility3' | 'Elite', number | null>>
  >;
  readonly weaponSet?: 1 | 2;
  readonly assumptions?: Pick<AttributeFacts, 'might' | 'fury' | 'quickness' | 'regeneration' | 'alacrity'> & {
    readonly fractal?: FractalBuffs;
  };
  readonly startAttunement?: string;
  readonly secondaryAttunement?: string;
  readonly evokerElement?: string;
  readonly selectedLegends?: readonly string[];
  readonly selectedPet?: string;
}

/** An editor can preview temporary conditions without changing the saved selections. */
export interface AttributePreview extends Pick<
  AttributeFacts,
  'merged' | 'shroud' | 'berserk' | 'shadeActive' | 'revealed' | 'enhancedBonds'
> {
  readonly skillsOnCooldown?: readonly number[];
}

export function specializationLines(profession: Profession) {
  if (!Object.hasOwn(professions, profession)) throw new RangeError('Unknown profession ' + profession);

  return professions[profession].lines;
}

/** Boon assumptions activate conditional traits. Combat applies the boons' own bonuses separately. */
export function calculateAttributes(build: AttributeBuild, preview: AttributePreview = {}) {
  const { equipment, weaponSet = 1, assumptions = {} } = build;

  if (![1, 2].includes(weaponSet)) throw new RangeError('Weapon set must be 1 or 2.');

  validateFractalBuffs(assumptions.fractal);
  const lines = specializationLines(build.profession);
  const { rules, signets } = professions[build.profession];
  const selections = build.specializations ?? [];
  for (const choice of selections) {
    if (!lines.some((line) => line.name === choice.name)) throw new RangeError('Unknown specialization ' + choice.name);
  }

  const activeTraits = selectTraits(lines, selections);
  const ids = new Set(activeTraits.map((trait) => trait.id));
  const facts: AttributeFacts = {
    might: Math.max(0, Math.min(25, assumptions.might ?? 0)),
    fury: assumptions.fury ?? false,
    alacrity: assumptions.alacrity ?? false,
    regeneration: assumptions.regeneration ?? false,
    quickness: assumptions.quickness ?? false,
    ...preview,
    weapons: weaponSet === 2 ? equipment.alternateWeapons : equipment.weapons,
    attunement: build.startAttunement ?? 'Fire',
    secondaryAttunement: build.secondaryAttunement,
    evokerElement: build.evokerElement,
    merged: selections.some((s) => s.name === 'Soulbeast') && (preview.merged ?? true),
    selectedLegends: build.selectedLegends,
    yearningEmpowerment: ids.has(revenantAttributes.YEARNING_EMPOWERMENT.id)
  };
  const contributions: Gw2AttributeContributions[] = [];
  for (const id of ids) {
    const rule = rules.get(id);

    if (rule) contributions.push(rule.calculate(facts));
  }

  if (facts.merged) {
    const name = build.selectedPet ?? RANGER_DEFAULT_PET_NAMES[0];
    const pet = Object.values(RANGER_PET_IDENTITIES).find((p) => p.name === name);

    if (!pet) throw new RangeError('Unknown pet ' + name);

    contributions.push(grants(soulbeastArchetypeAttributes(pet.archetype)));
  }

  // The calculator only knows skills with a passive attribute rule. Keep other IDs visible to the editor.
  const unmodeledSkillIds: number[] = [];

  for (const id of new Set(Object.values(build.selectedSkillIds ?? {}))) {
    if (id == null) continue;

    const skill = signets.get(id);

    if (!skill) {
      unmodeledSkillIds.push(id);
      continue;
    }

    contributions.push({
      attributeEffects: signetEffects(skill, {
        hasTrait: (traitId) => ids.has(traitId),
        onCooldown: preview.skillsOnCooldown?.includes(id),
        shroud: facts.shroud
      })
    });
  }

  const common = calculateCommonAttributes(
    { ...equipment, infusions: normalizeInfusions(equipment.infusions) },
    { weaponSet }
  );
  const base = finalizeAttributes(common, attributeSeedFromCommon(common), contributions, activeTraits);
  const { attributes } = applyFractalAttributes(base, assumptions.fractal);
  return { attributes: attributeTotals(attributes), breakdown: attributes, activeTraits, unmodeledSkillIds };
}
