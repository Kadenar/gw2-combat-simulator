import type { Gw2AttributeContributions } from '@kadenar/gw2-build-calculator/attributes';

import type { Gw2Build, ProfessionBuildAssumptions } from '#gw2/platform/builds/types.js';
import type { Gw2ModifierContext } from '#gw2/platform/combat/modifiers.js';
import type { ProfessionBalanceContext } from '#gw2/platform/profession-definition/balance-context.js';
import type { Skill } from '#gw2/platform/skills/types.js';

/** Attribute declarations read normalized loadout facts, never a browser build or a partially modified stat record. */
export interface Gw2AttributeLoadout {
  readonly weapons: readonly (string | undefined)[];
  readonly alternateWeapons: readonly (string | undefined)[];
  readonly assumptions: Readonly<ProfessionBuildAssumptions>;
  readonly selectedLegends: readonly string[];
  readonly merged: boolean;
}

export interface Gw2AttributeContext extends Gw2ModifierContext {
  readonly loadout: Gw2AttributeLoadout;
  readonly weaponSet: number;
  readonly balanceContext: ProfessionBalanceContext;
}

export interface Gw2BuildAttributeRuleContext {
  /** Native trait contributions join profession effects before conversions and finalization. */
  readonly attributeContributions?: Gw2AttributeContributionCalculator;
  /** The selected patch's declarations; omitted only for a base-data attribute calculation. */
  readonly balanceContext?: ProfessionBalanceContext;
  readonly build: Gw2Build;
  readonly selectedSkills: readonly Skill[];
  readonly weaponSet: number;
  readonly disabledTrait: string | null;
}

/** Active traits come from the profession's existing major/minor selection resolver. */
export type Gw2AttributeContributionCalculator = (context: Gw2AttributeContext) => readonly Gw2AttributeContributions[];
