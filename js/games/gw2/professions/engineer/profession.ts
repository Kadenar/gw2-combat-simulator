/** The site adds Engineer controls to the same combat family used by the standalone simulator. */
import { withNativePresentation } from '#gw2/platform/profession-definition/profession.js';
import { combat } from '#gw2/professions/engineer/combat.js';
import { bindEngineerCoreUi } from '#gw2/professions/engineer/core/presentation.js';
import { bindAmalgamUi } from '#gw2/professions/engineer/specializations/amalgam/presentation.js';
import { bindHolosmithUi } from '#gw2/professions/engineer/specializations/holosmith/presentation.js';
import { mechanistUi } from '#gw2/professions/engineer/specializations/mechanist/presentation.js';
import { bindScrapperUi } from '#gw2/professions/engineer/specializations/scrapper/presentation.js';

export { engineerCatalog, engineerNativeModules } from '#gw2/professions/engineer/catalog.js';

export const engineerProfession = withNativePresentation(combat, {
  modulePresentations: {
    Core: bindEngineerCoreUi,
    Amalgam: bindAmalgamUi,
    Holosmith: bindHolosmithUi,
    Mechanist: mechanistUi,
    Scrapper: bindScrapperUi
  }
});
