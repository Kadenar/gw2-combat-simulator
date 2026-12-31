/** Bind the site's Revenant views to the catalog used by combat. */
import { withNativePresentation } from '#gw2/platform/profession-definition/profession.js';
import { combat } from '#gw2/professions/revenant/combat.js';
import { revenantCoreUi } from '#gw2/professions/revenant/core/presentation.js';
import { conduitUi } from '#gw2/professions/revenant/specializations/conduit/presentation.js';
import { heraldUi } from '#gw2/professions/revenant/specializations/herald/presentation.js';
import { renegadeUi } from '#gw2/professions/revenant/specializations/renegade/presentation.js';
import { vindicatorUi } from '#gw2/professions/revenant/specializations/vindicator/presentation.js';

export { revenantCatalog, revenantNativeModules } from '#gw2/professions/revenant/catalog.js';

export const revenantProfession = withNativePresentation(combat, {
  modulePresentations: {
    Core: revenantCoreUi,
    Conduit: conduitUi,
    Herald: heraldUi,
    Renegade: renegadeUi,
    Vindicator: vindicatorUi
  }
});
