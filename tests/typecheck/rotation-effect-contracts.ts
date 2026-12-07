/** Rotation commands and editor changes accept only keys present in the buff catalog. */
import type { RotationEntryChanges } from '#gw2/app/rotation/editing/operations.js';
import type { RotationEffectCommand } from '#gw2/platform/builds/rotation.js';
import { ROTATION_BUFFS } from '#gw2/platform/equipment/rotation-effects.js';

void ({ type: 'buff', buff: 'fiery-greatsword' } satisfies RotationEffectCommand);
void ({ type: 'buff', buff: 'dragons-breath-bun' } satisfies RotationEffectCommand);
void ({ buff: 'block-of-tofu' } satisfies RotationEntryChanges);

// @ts-expect-error Unknown buff keys cannot enter canonical commands.
void ({ type: 'buff', buff: 'unsupported-buff' } satisfies RotationEffectCommand);
// @ts-expect-error Editor updates cannot introduce unknown buff keys.
void ({ buff: 'unsupported-buff' } satisfies RotationEntryChanges);
// @ts-expect-error The catalog has no unrestricted string index signature.
void ROTATION_BUFFS['unsupported-buff'];
