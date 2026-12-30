/** Maintained specialization and trait presentation, separate from authored combat behavior. */
interface CatalogEntity {
  readonly id: string | number;
  readonly name: string;
}

export interface Gw2TraitData extends CatalogEntity {
  readonly icon: string;
}

export interface Gw2SpecializationData extends CatalogEntity {
  readonly elite: boolean;
  readonly icon: string;
  readonly minorTraits: readonly Gw2TraitData[];
  readonly majorTraits: readonly (readonly Gw2TraitData[])[];
}

export interface ProfessionTraitSelection {
  readonly name?: string;
  /** Live trait positions. */
  readonly traits?: string;
  readonly disabledMinorTraits?: readonly number[];
  /** Explicit preview positions, including choices for unchanged layouts, keyed by patch ID. */
  readonly patchTraits?: Readonly<Record<string, string>>;
}

interface ProfessionTraitData {
  getActiveTraits(selections?: readonly ProfessionTraitSelection[] | null): Gw2TraitData[];
}

/**
 * Parses the canonical GW2 trait selection format.
 *
 * Example:
 *   "1-2-3" -> [1, 2, 3]
 *
 * Invalid or missing selections produce NaN entries, which are ignored by
 * active-trait resolution.
 */
function parseTraitChoices(value?: string | null): readonly number[] {
  return (value || '').split('-').map(Number);
}

/**
 * Indexes the nested specialization layout for active trait selection.
 */
function createProfessionTraitData(catalogSpecializations: readonly Gw2SpecializationData[]): ProfessionTraitData {
  // Index the immutable layout once; catalog overlays reuse the same specialization array.
  const byName = new Map(catalogSpecializations.map((specialization) => [specialization.name, specialization]));

  /**
   * Retrieves the active traits based on the selected specializations.
   */
  function getActiveTraits(selections: readonly ProfessionTraitSelection[] | null = []): Gw2TraitData[] {
    const active: Gw2TraitData[] = [];

    for (const selection of selections || []) {
      const specialization = selection.name ? byName.get(selection.name) : undefined;

      if (!specialization) continue;

      // Minor traits default to active, but explicit opt-outs must also remove their simulation effects.
      active.push(...specialization.minorTraits.filter((_, tier) => !selection.disabledMinorTraits?.includes(tier)));
      const picks = parseTraitChoices(selection.traits);

      for (let tier = 0; tier < specialization.majorTraits.length; tier += 1) {
        const choice = picks[tier];

        if (!(choice >= 1 && choice <= 3)) continue;

        const trait = specialization.majorTraits[tier]?.[choice - 1];

        if (trait) {
          active.push(trait);
        }
      }
    }

    return active;
  }

  return Object.freeze({ getActiveTraits });
}

const selectedTraitIndexes = new WeakMap<object, ProfessionTraitData>();

/** Resolve major and minor choices on the caller's active layout. */
export function selectTraits(
  lines: readonly Gw2SpecializationData[],
  selections?: readonly ProfessionTraitSelection[] | null
): Gw2TraitData[] {
  let index = selectedTraitIndexes.get(lines);

  if (!index) {
    index = createProfessionTraitData(lines);
    selectedTraitIndexes.set(lines, index);
  }

  return index.getActiveTraits(selections);
}
