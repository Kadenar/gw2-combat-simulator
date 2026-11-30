/** Calculates isolated conditional attributes from preview inputs without changing the saved build. */
import { attributePreviewControls, normalizeAttributePreview } from '#gw2/app/build/attribute-preview-controls.js';
import { samplePlayerAttributes } from '#gw2/app/build/attribute-sample.js';
import { createIsolatedPreview } from '#gw2/app/build/isolated-preview.js';
import type { AttributePreviewState } from '#gw2/app/build/types.js';
import { derivedAttribute } from '#gw2/platform/attributes/calculation.js';
import { ATTRIBUTE_KEYS, CONDITION_DURATION_KEYS } from '#gw2/platform/attributes/inputs.js';
import { GW2_STANDARD_BOONS } from '#gw2/platform/combat/boons.js';
import { BOON } from '#gw2/platform/constants.js';
import { relicConditionDurationBonus } from '#gw2/platform/equipment/relics/query.js';
import type { PreviewControl } from '#gw2/platform/profession-presentation/attribute-preview.js';
import type { Gw2Config } from '#gw2/platform/simulation/config.js';

/** Query isolated conditional attributes; no preview inputs enter the saved build or simulation results. */
export function calculateAttributePreview(
  app: AttributePreviewState,
  input: Readonly<Record<string, unknown>> = {}
): NonNullable<AttributePreviewState['attributeData']> {
  return calculatePreview(app, input, attributePreviewControls(app));
}

function calculatePreview(
  app: AttributePreviewState,
  input: Readonly<Record<string, unknown>>,
  controls: readonly PreviewControl[]
) {
  const values = normalizeAttributePreview(controls, input);
  const boons = Object.fromEntries(
    GW2_STANDARD_BOONS.map((key) => [key, key === BOON.MIGHT ? Number(values[key] || 0) : Boolean(values[key])])
  );
  const weaponSet = app.attributeWeaponSet === 2 ? 2 : 1;
  const { preview, context, config } = createIsolatedPreview(app, controls, values, boons, weaponSet);
  const data = structuredClone(preview.attributeData!);
  const disabledTraits = new Set(
    controls
      .filter((control) => control.kind === 'queryTrait' && !values[control.key])
      .map((control) => app.attributeData!.activeTraits.find((trait) => trait.name === control.field)?.id)
  );
  const targetHealth = Number(values.targetHealth ?? 100) / 100;
  const queryConfig: Gw2Config = {
    ...config,
    startingWeaponSet: weaponSet,
    boons,
    selectedTraitIds: config.selectedTraitIds?.filter((id) => !disabledTraits.has(id)),
    target: {
      ...config.target,
      health: 100,
      startingHealthFraction: targetHealth,
      defiant: Boolean(values.defiant ?? values.flanking),
      conditions: {}
    }
  };
  const { stats, critical, query, event, runtime, time, queryOptions } = samplePlayerAttributes(
    app.profession,
    queryConfig,
    { context, controls }
  );
  const set = (name: string, final: number): void => {
    const original = data.attributes[name] || derivedAttribute(0);
    data.attributes[name] = Object.assign({}, original, { final, conditional: final - original.final });
  };

  for (const [name, key] of Object.entries(ATTRIBUTE_KEYS)) set(name, stats[key]);

  set('Critical Chance', (critical.chanceBeforeCap ?? critical.chance) * 100);
  set('Critical Damage', critical.damage * 100);
  set(
    'Condition Duration',
    data.attributes['Condition Duration'].final +
      (stats.expertise - preview.attributeData!.attributes.Expertise.final) / 15 +
      relicConditionDurationBonus(runtime, time) * 100
  );
  set(
    'Boon Duration',
    data.attributes['Boon Duration'].final +
      (stats.concentration - preview.attributeData!.attributes.Concentration.final) / 15
  );

  if (queryOptions.conditionDurations) {
    const duration = (query.conditionDurationMultiplier('', time, stats, event, runtime) - 1) * 100;
    set('Condition Duration', duration);
    for (const [name, condition] of Object.entries(CONDITION_DURATION_KEYS))
      set(name, (query.conditionDurationMultiplier(condition, time, stats, event, runtime) - 1) * 100 - duration);
  }

  return data;
}
