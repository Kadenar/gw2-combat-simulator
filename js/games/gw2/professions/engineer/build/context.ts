/** Bind the site's active preview to the shared Engineer build mapping. */
import type { BoundProfession } from '#gw2/build-context/types.js';
import { withActivePatchPreview } from '#gw2/integrations/patches/active-profession.js';
import { bindContext } from '#gw2/professions/engineer/combat.js';
import { engineerProfession } from '#gw2/professions/engineer/profession.js';

export { toApplicationBuild } from '#gw2/professions/engineer/build/build.js';

export const profession: BoundProfession = withActivePatchPreview(engineerProfession);

export const createBuildContext = bindContext(profession);
