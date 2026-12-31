/** Bind the site's Ranger views to the catalog used by combat. */
import { withNativePresentation } from '#gw2/platform/profession-definition/profession.js';
import { combat } from '#gw2/professions/ranger/combat.js';
import { bindRangerCoreUi } from '#gw2/professions/ranger/core/presentation.js';
import { rangerFamilyUi } from '#gw2/professions/ranger/family-presentation.js';
import { bindDruidUi } from '#gw2/professions/ranger/specializations/druid/presentation.js';
import { bindGaleshotUi } from '#gw2/professions/ranger/specializations/galeshot/presentation.js';
import { bindSoulbeastUi } from '#gw2/professions/ranger/specializations/soulbeast/presentation.js';
import { bindUntamedUi } from '#gw2/professions/ranger/specializations/untamed/presentation.js';

export { rangerCatalog, rangerNativeModules } from '#gw2/professions/ranger/catalog.js';

export const rangerProfession = withNativePresentation(combat, {
  modulePresentations: {
    Core: bindRangerCoreUi,
    Druid: bindDruidUi,
    Galeshot: bindGaleshotUi,
    Soulbeast: bindSoulbeastUi,
    Untamed: bindUntamedUi
  },
  presentation: rangerFamilyUi
});
