/** Bind the site's Necromancer views to the catalog used by combat. */
import { withNativePresentation } from '#gw2/platform/profession-definition/profession.js';
import { combat } from '#gw2/professions/necromancer/combat.js';
import { bindNecromancerCoreUi } from '#gw2/professions/necromancer/core/presentation.js';
import { necromancerFamilyUi } from '#gw2/professions/necromancer/family-presentation.js';
import { bindHarbingerUi } from '#gw2/professions/necromancer/specializations/harbinger/presentation.js';
import { bindReaperUi } from '#gw2/professions/necromancer/specializations/reaper/presentation.js';
import { bindRitualistUi } from '#gw2/professions/necromancer/specializations/ritualist/presentation.js';
import { bindScourgeUi } from '#gw2/professions/necromancer/specializations/scourge/presentation.js';

export { necromancerCatalog, necromancerNativeModules } from '#gw2/professions/necromancer/catalog.js';

export const necromancerProfession = withNativePresentation(combat, {
  modulePresentations: {
    Core: bindNecromancerCoreUi,
    Harbinger: bindHarbingerUi,
    Reaper: bindReaperUi,
    Ritualist: bindRitualistUi,
    Scourge: bindScourgeUi
  },
  presentation: necromancerFamilyUi
});
