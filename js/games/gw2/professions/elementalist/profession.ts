/** Bind the site's Elementalist views to the catalog used by combat. */
import { withNativePresentation } from '#gw2/platform/profession-definition/profession.js';
import { combat } from '#gw2/professions/elementalist/combat.js';
import { bindElementalistCoreUi } from '#gw2/professions/elementalist/core/presentation.js';
import { bindElementalistFamilyUi } from '#gw2/professions/elementalist/family-presentation.js';
import { catalystUi } from '#gw2/professions/elementalist/specializations/catalyst/presentation.js';
import { evokerUi } from '#gw2/professions/elementalist/specializations/evoker/presentation.js';
import { tempestUi } from '#gw2/professions/elementalist/specializations/tempest/presentation.js';
import { weaverUi } from '#gw2/professions/elementalist/specializations/weaver/presentation.js';

export { elementalistCatalog, elementalistNativeModules } from '#gw2/professions/elementalist/catalog.js';

export const elementalistProfession = withNativePresentation(combat, {
  modulePresentations: {
    Core: bindElementalistCoreUi,
    Catalyst: catalystUi,
    Evoker: evokerUi,
    Tempest: tempestUi,
    Weaver: weaverUi
  },
  presentation: bindElementalistFamilyUi
});
