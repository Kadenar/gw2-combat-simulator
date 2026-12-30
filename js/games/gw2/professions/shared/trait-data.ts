import { selectTraits, type ProfessionTraitSelection } from '@kadenar/gw2-build-calculator/traits';

import type { CanonicalCatalog, CatalogEntity } from '#gw2/platform/skills/types.js';

type TraitLayoutCatalog = Pick<CanonicalCatalog, 'balanceDataContext'>;

/** The preview ID when that patch relays this line; null while Live positions still select the same traits. */
export function relaidPatchId(catalog: TraitLayoutCatalog, name: string | undefined): string | null {
  const context = catalog.balanceDataContext;
  return name && context?.relaidSpecializations?.includes(name) ? context.patchId : null;
}

/**
 * Explicit preview choices override Live positions even when the layout is unchanged. Relaid lines stay empty
 * without preview choices instead of misreading Live slots in a different layout.
 */
export function traitPositions(catalog: TraitLayoutCatalog, selection: ProfessionTraitSelection): string {
  const patchId = catalog.balanceDataContext?.patchId;
  const previewTraits = patchId && patchId !== 'current' ? selection.patchTraits?.[patchId] : undefined;
  return previewTraits ?? (relaidPatchId(catalog, selection.name) ? '0-0-0' : (selection.traits ?? ''));
}

/** Relaid lines that still need preview positions; the trait panel and patch comparison ask for them. */
export function missingPatchTraits(
  catalog: TraitLayoutCatalog,
  selections: readonly ProfessionTraitSelection[] | null | undefined
): string[] {
  return (selections ?? [])
    .filter((selection) => {
      const patchId = relaidPatchId(catalog, selection.name);
      return patchId !== null && selection.patchTraits?.[patchId] === undefined;
    })
    .map(({ name }) => name!);
}

/** Resolve saved positions against the selected patch, sharing an index across catalogs with the same layout. */
export function selectedTraits(
  catalog: Pick<CanonicalCatalog, 'specializations' | 'balanceDataContext'>,
  selections?: readonly ProfessionTraitSelection[] | null
): CatalogEntity[] {
  return selectTraits(
    catalog.specializations,
    selections?.map((selection) => ({ ...selection, traits: traitPositions(catalog, selection) }))
  );
}
