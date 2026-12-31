/** Apply the site's active preview to the shared Necromancer build mapping. */
import type { BoundProfession } from '#gw2/build-context/types.js';
import { withActivePatchPreview } from '#gw2/integrations/patches/active-profession.js';
import { bindContext } from '#gw2/professions/necromancer/combat.js';
import { necromancerProfession } from '#gw2/professions/necromancer/profession.js';

export { toApplicationBuild } from '#gw2/professions/necromancer/build/build.js';

export const profession: BoundProfession = withActivePatchPreview(necromancerProfession);

export const createBuildContext = bindContext(profession);
