/** Apply the site's active preview to the shared Ranger build mapping. */
import type { BoundProfession } from '#gw2/build-context/types.js';
import { withActivePatchPreview } from '#gw2/integrations/patches/active-profession.js';
import { bindContext } from '#gw2/professions/ranger/combat.js';
import { rangerProfession } from '#gw2/professions/ranger/profession.js';

export { toApplicationBuild } from '#gw2/professions/ranger/build/build.js';

export const profession: BoundProfession = withActivePatchPreview(rangerProfession);

export const createBuildContext = bindContext(profession);
