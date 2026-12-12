import { CONDITION } from '#gw2/platform/constants.js';
import type { MesmerCloneAttack } from '#gw2/professions/mesmer/core/mechanics/illusions/types.js';
import { MESMER_SKILL_IDS as ID } from '#gw2/professions/mesmer/data/ids.js';

// Sibling clones respond at different times. Use typical delays rounded to the combat tick for each action.
export const axeCloneTiming = { responseMs: 120, symmetryCastMs: 1320, symmetryHitMs: 920 } as const;

/** Axe clones retain their own attack strength, payloads, and cadence independently of player attacks. */
export const axeCloneAttack = {
  weaponStrength: 28.5,
  id: ID.LACERATING_CHOP,
  name: 'Lacerating Chop',
  coefficient: 0.55,
  hits: 1,
  firstAttackDelay: 1.2,
  windupMs: 520,
  interval: 1.56,
  conditions: [
    { type: 'condition', condition: CONDITION.BLEEDING, duration: 1, stacks: 1 },
    { type: 'condition', condition: CONDITION.TORMENT, duration: 1, stacks: 1 }
  ]
} satisfies MesmerCloneAttack;
