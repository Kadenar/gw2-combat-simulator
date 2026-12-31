/** Apply the site's active preview to the shared Thief build mapping. */
import type { BoundProfession } from '#gw2/build-context/types.js';
import { withActivePatchPreview } from '#gw2/integrations/patches/active-profession.js';
import { bindContext } from '#gw2/professions/thief/combat.js';
import { thiefProfession } from '#gw2/professions/thief/profession.js';

export { toApplicationBuild } from '#gw2/professions/thief/build/build.js';

export const profession: BoundProfession = withActivePatchPreview(thiefProfession);

export const createBuildContext = bindContext(profession);
