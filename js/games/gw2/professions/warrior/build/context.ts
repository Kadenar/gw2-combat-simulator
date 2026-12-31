/** Apply the site's active preview to the shared Warrior build mapping. */
import type { BoundProfession } from '#gw2/build-context/types.js';
import { withActivePatchPreview } from '#gw2/integrations/patches/active-profession.js';
import { bindContext } from '#gw2/professions/warrior/combat.js';
import { warriorProfession } from '#gw2/professions/warrior/profession.js';

export { toApplicationBuild } from '#gw2/professions/warrior/build/build.js';

export const profession: BoundProfession = withActivePatchPreview(warriorProfession);

export const createBuildContext = bindContext(profession);
