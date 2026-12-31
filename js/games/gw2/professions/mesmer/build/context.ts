/** Apply the site's active preview to the shared Mesmer build mapping. */
import type { BoundProfession } from '#gw2/build-context/types.js';
import { withActivePatchPreview } from '#gw2/integrations/patches/active-profession.js';
import { bindContext } from '#gw2/professions/mesmer/combat.js';
import { mesmerProfession } from '#gw2/professions/mesmer/profession.js';

export { toApplicationBuild } from '#gw2/professions/mesmer/build/build.js';

export const profession: BoundProfession = withActivePatchPreview(mesmerProfession);

export const createBuildContext = bindContext(profession);
