/** Share passive skill bonuses and trait requirements between the editor and combat. */
import { passiveEffects, type BonusSource } from '../attributes/passives.js';

export const guardianSignets = {
  BANE_SIGNET: { id: 9093, attributeBonuses: { power: 180 } },
  SIGNET_OF_WRATH: { id: 9151, attributeBonuses: { conditionDamage: 180 } }
} as const;

export const PERFECT_INSCRIPTIONS = { id: 579, attributeMultiplier: 1.2 } as const;

export const elementalistSignets = { SIGNET_OF_FIRE: { id: 5542, attributeBonuses: { precision: 180 } } } as const;

export const WRITTEN_IN_STONE = { id: 287 } as const;

export const thiefSignets = {
  ASSASSINS_SIGNET: { id: 13046, attributeBonuses: { power: 180 } },
  SIGNET_OF_AGILITY: { id: 13062, attributeBonuses: { precision: 180 } }
} as const;

export const warriorSignets = {
  SIGNET_OF_MIGHT: { id: 14404, attributeBonuses: { power: 180 } },
  SIGNET_OF_FURY: { id: 14410, attributeBonuses: { precision: 180 } }
} as const;

export const necromancerSignets = { SIGNET_OF_SPITE: { id: 10622, attributeBonuses: { power: 180 } } } as const;

export const mesmerSignets = {
  SIGNET_OF_DOMINATION: { id: 10232, attributeBonuses: { conditionDamage: 180 } },
  SIGNET_OF_MIDNIGHT: { id: 10234, attributeBonuses: { expertise: 180 } }
} as const;

export const rangerSignets = { SIGNET_OF_THE_WILD: { id: 12491, attributeBonuses: { ferocity: 180 } } } as const;

interface SignetState {
  readonly hasTrait: (id: number) => boolean;
  readonly onCooldown?: boolean;
  readonly shroud?: boolean;
  readonly excludedActor?: boolean;
  readonly attributeMultiplier?: (id: number) => number;
}

/** Retain passives through recharge only when the matching trait is active. */
export function signetEffects(
  skill: BonusSource & { readonly id: string | number },
  state: SignetState
): ReturnType<typeof passiveEffects> {
  const guardian = skill.id === guardianSignets.BANE_SIGNET.id || skill.id === guardianSignets.SIGNET_OF_WRATH.id;
  const perfect = guardian && state.hasTrait(PERFECT_INSCRIPTIONS.id);
  const retained =
    perfect || (skill.id === elementalistSignets.SIGNET_OF_FIRE.id && state.hasTrait(WRITTEN_IN_STONE.id));
  const suppressed = state.excludedActor || (skill.id === necromancerSignets.SIGNET_OF_SPITE.id && state.shroud);
  const enabled = !suppressed && (retained || !state.onCooldown);
  const multiplier = perfect
    ? (state.attributeMultiplier?.(PERFECT_INSCRIPTIONS.id) ?? PERFECT_INSCRIPTIONS.attributeMultiplier)
    : 1;
  return passiveEffects(skill, skill.id, enabled, multiplier);
}
