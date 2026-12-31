/** Bind the site's Mesmer views to the catalog used by combat. */
import { withNativePresentation } from '#gw2/platform/profession-definition/profession.js';
import { combat } from '#gw2/professions/mesmer/combat.js';
import { mesmerCoreUi } from '#gw2/professions/mesmer/core/presentation.js';
import { chronomancerUi } from '#gw2/professions/mesmer/specializations/chronomancer/presentation.js';
import { mirageUi } from '#gw2/professions/mesmer/specializations/mirage/presentation.js';
import { troubadourUi } from '#gw2/professions/mesmer/specializations/troubadour/presentation.js';
import { virtuosoUi } from '#gw2/professions/mesmer/specializations/virtuoso/presentation.js';

export { mesmerCatalog, mesmerNativeModules } from '#gw2/professions/mesmer/catalog.js';

export const mesmerProfession = withNativePresentation(combat, {
  modulePresentations: {
    Core: mesmerCoreUi,
    Chronomancer: chronomancerUi,
    Mirage: mirageUi,
    Troubadour: troubadourUi,
    Virtuoso: virtuosoUi
  }
});
