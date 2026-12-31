/** Bind the site's Guardian views to the catalog used by combat. */
import { withNativePresentation } from '#gw2/platform/profession-definition/profession.js';
import { combat } from '#gw2/professions/guardian/combat.js';
import { bindGuardianCoreUi } from '#gw2/professions/guardian/core/presentation.js';
import { bindDragonhunterUi } from '#gw2/professions/guardian/specializations/dragonhunter/presentation.js';
import { bindFirebrandUi } from '#gw2/professions/guardian/specializations/firebrand/presentation.js';
import { bindLuminaryUi } from '#gw2/professions/guardian/specializations/luminary/presentation.js';
import { bindWillbenderUi } from '#gw2/professions/guardian/specializations/willbender/presentation.js';

export { guardianCatalog, guardianNativeModules } from '#gw2/professions/guardian/catalog.js';

export const guardianProfession = withNativePresentation(combat, {
  modulePresentations: {
    Core: bindGuardianCoreUi,
    Dragonhunter: bindDragonhunterUi,
    Firebrand: bindFirebrandUi,
    Luminary: bindLuminaryUi,
    Willbender: bindWillbenderUi
  }
});
