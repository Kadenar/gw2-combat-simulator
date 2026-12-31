/** Apply the site's active preview to the shared Elementalist build mapping. */
import type { BoundProfession } from '#gw2/build-context/types.js';
import { withActivePatchPreview } from '#gw2/integrations/patches/active-profession.js';
import { bindContext } from '#gw2/professions/elementalist/combat.js';
import { elementalistProfession } from '#gw2/professions/elementalist/profession.js';

export { toApplicationBuild } from '#gw2/professions/elementalist/build/build.js';

export const profession: BoundProfession = withActivePatchPreview(elementalistProfession);

export const createBuildContext = bindContext(profession);
