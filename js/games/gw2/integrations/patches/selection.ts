import type { ProfessionBalanceContext } from '#gw2/platform/profession-definition/balance-context.js';
import type { AnyNativeModule } from '#gw2/platform/profession-definition/module-types.js';
import type { Gw2Config } from '#gw2/platform/simulation/config.js';
import type { CanonicalCatalog } from '#gw2/platform/skills/types.js';

export const CURRENT_PATCH_ID = 'current';

/** Current balance uses the live modules directly and needs no preview catalog or authoring metadata. */
export function currentPatch(catalog: Readonly<CanonicalCatalog>, modules: readonly AnyNativeModule[]): ResolvedPatch {
  const rules = modules.flatMap((module) => module.modifiers.modifierRules ?? []);
  return Object.freeze({
    id: CURRENT_PATCH_ID,
    key: JSON.stringify([CURRENT_PATCH_ID, []]),
    catalog,
    balanceContext: Object.freeze({ catalog, modifierRulesById: new Map(rules.map((rule) => [rule.id, rule])) }),
    reworks: Object.freeze([])
  });
}

/** Serializable choice of game data; experimental values belong only to the preview session. */
export interface PatchSelection {
  readonly id: string;
  readonly values?: Readonly<Record<string, number>>;
}

/** One normalized selection shares its immutable catalog and balance context across all consumers. */
export interface ResolvedPatch extends PatchSelection {
  readonly key: string;
  readonly catalog: Readonly<CanonicalCatalog>;
  readonly balanceContext: ProfessionBalanceContext;
  readonly reworks: readonly string[];
}

/** Keep the engine wire representation at this boundary instead of propagating two selection arguments. */
export function selectionFromConfig(config: Readonly<Gw2Config>): PatchSelection {
  return { id: config.patchId || CURRENT_PATCH_ID, values: config.previewValues };
}
