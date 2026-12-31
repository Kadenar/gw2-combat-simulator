/** Apply the site's active preview to the shared Guardian build mapping. */
import type { BoundProfession } from '#gw2/build-context/types.js';
import { withActivePatchPreview } from '#gw2/integrations/patches/active-profession.js';
import { bindContext } from '#gw2/professions/guardian/combat.js';
import { guardianProfession } from '#gw2/professions/guardian/profession.js';

export { toApplicationBuild } from '#gw2/professions/guardian/build/build.js';

export const profession: BoundProfession = withActivePatchPreview(guardianProfession);

export const createBuildContext = bindContext(profession);
