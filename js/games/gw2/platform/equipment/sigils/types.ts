import type { SigilStats } from '@kadenar/gw2-build-calculator/equipment';

import type { BoonId } from '#gw2/platform/constants.js';

export interface Gw2SigilSet {
  readonly names?: readonly string[];
  readonly boonDurationBonus?: number;
  readonly criticalChanceBonus?: number;
  readonly strikeAdd?: number;
  readonly strikeMultiplier?: number;
  readonly nightStrikeMultiplier?: number;
  readonly conditionAdd?: number;
  readonly conditionDurationBonus?: number;
  readonly conditionDurationBonuses?: Readonly<Record<string, number>>;
}

interface Gw2SigilProcFields {
  readonly trigger: string;
  readonly cooldown: number;
  readonly icon?: string;
  readonly coefficient?: number;
  readonly weaponStrength?: number;
  readonly canCrit?: boolean;
  readonly projectile?: boolean;
  readonly condition?: string;
  readonly stacks?: number;
  readonly duration?: number;
  readonly amount?: number;
}

/** Boon proc declarations must identify their boon before they can enter the static data table. */
export type Gw2SigilProc = Gw2SigilProcFields &
  (
    | { readonly effect: 'boon'; readonly boon: BoonId }
    | {
        readonly effect:
          'strike' | 'condition' | 'next-hit-condition' | 'strike-condition' | 'endurance' | 'severance' | 'recharge';
      }
  );

export interface Gw2SigilDataEntry extends SigilStats {
  readonly icon: string;
}
