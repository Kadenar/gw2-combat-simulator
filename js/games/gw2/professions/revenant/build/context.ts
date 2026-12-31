/** Apply the site's active preview to the shared Revenant build mapping. */
import type { BoundProfession } from '#gw2/build-context/types.js';
import { withActivePatchPreview } from '#gw2/integrations/patches/active-profession.js';
import { bindContext } from '#gw2/professions/revenant/combat.js';
import { revenantProfession } from '#gw2/professions/revenant/profession.js';

export { toApplicationBuild } from '#gw2/professions/revenant/build/build.js';

export const profession: BoundProfession = withActivePatchPreview(revenantProfession);

export const createBuildContext = bindContext(profession);
