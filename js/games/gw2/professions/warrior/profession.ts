/** Bind the site's Warrior views to the catalog used by combat. */
import { withNativePresentation } from '#gw2/platform/profession-definition/profession.js';
import { combat } from '#gw2/professions/warrior/combat.js';
import { warriorCoreUi } from '#gw2/professions/warrior/core/presentation.js';
import { berserkerUi } from '#gw2/professions/warrior/specializations/berserker/presentation.js';
import { bladeswornUi } from '#gw2/professions/warrior/specializations/bladesworn/presentation.js';
import { paragonUi } from '#gw2/professions/warrior/specializations/paragon/presentation.js';
import { spellbreakerUi } from '#gw2/professions/warrior/specializations/spellbreaker/presentation.js';

export { warriorCatalog, warriorNativeModules } from '#gw2/professions/warrior/catalog.js';

export const warriorProfession = withNativePresentation(combat, {
  modulePresentations: {
    Core: warriorCoreUi,
    Berserker: berserkerUi,
    Bladesworn: bladeswornUi,
    Paragon: paragonUi,
    Spellbreaker: spellbreakerUi
  }
});
