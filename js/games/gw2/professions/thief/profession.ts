/** Bind the site's Thief views to the catalog used by combat. */
import { withNativePresentation } from '#gw2/platform/profession-definition/profession.js';
import { combat } from '#gw2/professions/thief/combat.js';
import { thiefCoreUi } from '#gw2/professions/thief/core/presentation.js';
import { antiquaryUi } from '#gw2/professions/thief/specializations/antiquary/presentation.js';
import { daredevilUi } from '#gw2/professions/thief/specializations/daredevil/presentation.js';
import { deadeyeUi } from '#gw2/professions/thief/specializations/deadeye/presentation.js';
import { specterUi } from '#gw2/professions/thief/specializations/specter/presentation.js';

export { thiefCatalog, thiefNativeModules } from '#gw2/professions/thief/catalog.js';

export const thiefProfession = withNativePresentation(combat, {
  modulePresentations: {
    Core: thiefCoreUi,
    Antiquary: antiquaryUi,
    Daredevil: daredevilUi,
    Deadeye: deadeyeUi,
    Specter: specterUi
  }
});
