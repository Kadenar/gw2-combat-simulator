import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createDefaultBuild as createDefaultBuildFor,
  replaceBuild as replaceBuildFor
} from '#gw2/app/build/state/persistence.js';
import { captureAnalysisRequestSnapshot } from '#gw2/app/simulation/analysis-request-snapshot.js';
import {
  calculateContributionBatch,
  calculateContributionComparisons,
  mergeModifierContributions,
  modifierContributionWorkerCount,
  partitionModifierComparisons
} from '#gw2/app/simulation/modifier-contributions/modifier-contributions.js';
import { bindBuildContext } from '#gw2/build-context/create.js';
import {
  calculateCommonAttributes,
  finalizeBuildAttributes,
  resolveAttributeEffects
} from '#gw2/platform/attributes/calculation.js';
import { attributeSeedFromCommon } from '#gw2/platform/attributes/inputs.js';
import { resolveSelectedSkillLoadout } from '#gw2/platform/builds/skill-loadout.js';
import { createGw2CombatQuery } from '#gw2/platform/combat-calculation/combat-query.js';
import { UTILITY_STAT_DATA } from '#gw2/platform/equipment/consumables/utilities.js';
import { GEAR_STATS } from '#gw2/platform/equipment/gear/prefixes/data.js';
import { aggregateSigilSet, setWeaponSigil } from '#gw2/platform/equipment/sigils/loadout.js';
import { normalizeTransitionDelays } from '#gw2/platform/execution/transition-lockouts.js';
import { simulateGw2 } from '#gw2/platform/simulation/simulate.js';
import { mesmerAppAdapter } from '#gw2/professions/mesmer/app/app-definition.js';
import { mesmerCatalog } from '#gw2/professions/mesmer/catalog.js';
import { MESMER_SKILL_IDS as ID } from '#gw2/professions/mesmer/data/ids.js';
import { captureAnalysisFixture } from '#tests/helpers/analysis-requests.js';
import { createCalculateAttributes, createProfessionBuildAttributeRules } from '#tests/helpers/build-attributes.js';
import { cast } from '#tests/helpers/commands.js';
import { modifierContributionRequest } from '#tests/helpers/modifier-contributions.js';

// Attribute assertions use the same calculator composed into the Mesmer adapter.
const calcAttributes = createCalculateAttributes(
  createProfessionBuildAttributeRules(mesmerCatalog),
  mesmerAppAdapter.profession.attributeContributions
);
const createDefaultBuild = () => createDefaultBuildFor(mesmerAppAdapter);
const replaceBuild = (saved) => replaceBuildFor(saved, mesmerAppAdapter);

// Canonical commands keep the intended specialization variant when skills share a display name.

test('flat writ attributes feed conversions while converted utility attributes do not', () => {
  // Writs enter the shared source pool once, allowing Evolve and native traits to convert their flat grants.
  const build = createDefaultBuild();

  build.utility = '';
  const baseline = calculateCommonAttributes(build);
  for (const [utility, stat] of [
    ['Writ of Masterful Strength', 'Power'],
    ['Writ of Masterful Malice', 'Condition Damage']
  ]) {
    const result = calculateCommonAttributes({ ...build, utility });
    const amount = UTILITY_STAT_DATA[utility][stat];
    // Authored flat grants retain utility provenance and feed conversion exactly once.
    assert.equal(result.attributes[stat].utility, amount);
    assert.equal(result.attributes[stat].final - baseline.attributes[stat].final, amount);
    assert.equal(result.commonContext.conversionPool[stat] - baseline.commonContext.conversionPool[stat], amount);
  }

  const converted = calculateCommonAttributes({ ...build, utility: 'Superior Sharpening Stone' });
  assert.equal(converted.attributes.Power.utility, 0);
  assert.ok(converted.commonContext.conversions.some((conversion) => conversion.source === 'utility'));
  assert.deepEqual(converted.commonContext.conversionPool, baseline.commonContext.conversionPool);
});

// Excluding infusions removes their contribution before conversions without mutating the saved allocation.
test('infusion inclusion is reversible and matches an unequipped calculation', () => {
  const build = createDefaultBuild();
  build.infusions = [
    { stat: 'Precision', count: 4 },
    { stat: 'Power', count: 14 }
  ];
  const allocation = structuredClone(build.infusions);
  const enabled = calculateCommonAttributes(build);
  build.includeInfusions = false;
  const disabled = calculateCommonAttributes(build);
  const empty = calculateCommonAttributes({ ...build, includeInfusions: true, infusions: [] });
  assert.deepEqual(disabled.attributes, empty.attributes);
  assert.deepEqual(disabled.commonContext.conversionPool, empty.commonContext.conversionPool);
  assert.equal(disabled.attributes.Precision.infusions, 0);
  assert.ok(enabled.attributes.Precision.infusions > 0);
  assert.deepEqual(build.infusions, allocation);
  build.includeInfusions = true;
  assert.deepEqual(calculateCommonAttributes(build).attributes, enabled.attributes);
});

test('build contexts calculate each requested weapon set once and detach configuration seeds', () => {
  const calculatedSets = [];
  const createBuildContext = bindBuildContext({
    ...mesmerAppAdapter.profession,
    attributeContributions: ({ weaponSet }) => {
      calculatedSets.push(weaponSet);
      return [{ attributeEffects: [{ kind: 'flat', to: 'Power', amount: weaponSet * 100, feedsConversions: 'all' }] }];
    }
  })(() => ({}), { assumptionControls: [], resolveSkillLoadout: resolveSelectedSkillLoadout });
  const input = {
    analysis: { needsPatchComparison: () => false, state: { results: null } },
    build: createDefaultBuild(),
    patch: mesmerAppAdapter.profession.resolvePatch({ id: 'current' }),
    transitionDelays: normalizeTransitionDelays()
  };
  // Trait membership now comes from the selected layout, including for synthetic attribute callbacks.
  const catalog = {
    ...input.patch.catalog,
    specializations: [{ name: 'Test line', minorTraits: [{ id: 1, name: 'Test' }], majorTraits: [] }]
  };
  input.patch = { ...input.patch, catalog, balanceContext: { ...input.patch.balanceContext, catalog } };
  input.build.specializations = [{ name: 'Test line', traits: '0-0-0' }];
  for (const type of [null, 'Trait', 'Boon', 'Sigil', 'Food', 'Skill']) {
    calculatedSets.length = 0;
    const context = createBuildContext({
      ...input,
      disabledModifier: type ? { id: `${type}:Test`, type, name: 'Test', label: 'Test', skillId: 1 } : undefined
    });
    const beforePreview = context.simulationConfig();
    assert.deepEqual(beforePreview.selectedTraitIds, type === 'Trait' ? [] : [1]);
    assert.deepEqual(calculatedSets, []);
    const attributes = context.attributes(2);
    assert.equal(context.attributes(2), attributes);
    assert.deepEqual(calculatedSets, [2]);
    const config = context.simulationConfig();
    assert.deepEqual(calculatedSets, [2]);
    assert.deepEqual(config, beforePreview);
    assert.equal(attributes.attributes.Power.traits, 200);
    assert.deepEqual(attributes.attributeSeed, config.attributeInputs.weaponSets[1]);
    config.attributeInputs.weaponSets[1].commonTotals.power = 999;
    assert.deepEqual(context.simulationConfig(), beforePreview);
    assert.deepEqual(calculatedSets, [2]);
    context.attributes(1);
    assert.deepEqual(calculatedSets, [2, 1]);
  }
});

test('modifier requests preserve workspace target settings for baseline and removed effects', () => {
  const sourceConfig = Object.freeze({
    randomness: Object.freeze({ mode: 'stochastic', seed: 7 }),
    target: Object.freeze({ health: 1000, armor: 2000, startingHealthFraction: 0.75 })
  });
  // Every relic must retain finite health and starting health, including when the relic itself is removed.
  for (const relic of ['', 'Thief', 'Fractal', 'Eagle']) {
    const app = {
      analysis: { needsPatchComparison: () => false, state: { results: null } },
      patch: mesmerAppAdapter.profession.resolvePatch({ id: 'current' }),
      build: { rotation: [], relic, assumptions: { might: 1 }, weaponSigils: [], food: '' },
      attributeData: { activeTraits: [] }
    };
    const disabledEffects = [];
    const request = captureAnalysisRequestSnapshot(
      { build: app.build, patch: app.patch },
      {
        profession: mesmerAppAdapter.profession,
        createBuildContext: ({ disabledModifier: disabled }) => {
          disabledEffects.push(disabled?.id ?? null);
          return { simulationConfig: () => sourceConfig, attributes: () => ({ activeTraits: [] }) };
        }
      }
    ).modifiers(100);
    assert.deepEqual(disabledEffects, [null, null, 'Boon:might', ...(relic ? [`Relic:${relic}`] : [])]);
    assert.equal(request.contentId, 'mesmer');
    assert.equal(request.baselineDps, 100);
    for (const config of request.comparisons.map(({ config }) => config)) {
      assert.deepEqual(config.randomness, { mode: 'deterministic', seed: 7 });
      assert.deepEqual(config.target, sourceConfig.target);
    }
  }

  assert.equal(sourceConfig.randomness.mode, 'stochastic');
  assert.equal(sourceConfig.target.health, 1000);
});

test('shared contribution comparisons accept a profession simulator', () => {
  const simulated = [];
  const simulate = (_rotation, config) => {
    simulated.push(config);
    return { dps: config.dps };
  };

  const contributions = calculateContributionComparisons(
    {
      rotation: [],
      baselineDps: 100,
      comparisons: [
        {
          modifier: { id: 'test', label: 'Test modifier' },
          config: { dps: 80 }
        }
      ]
    },
    simulate
  );

  // The explicit baseline is reused; only the removed modifier requires simulation.
  assert.deepEqual(simulated, [{ dps: 80 }]);
  assert.deepEqual(contributions, [
    {
      id: 'test',
      name: 'Test modifier',
      dpsIncrease: 20,
      pctIncrease: 25
    }
  ]);
});

// Explicit baselines must remain valid even when the comparison list is empty.
test('modifier contributions reject missing or nonfinite baseline DPS', () => {
  for (const baselineDps of [undefined, NaN, Infinity, -Infinity]) {
    assert.throws(() => mergeModifierContributions(baselineDps, []), /finite baseline DPS/);
    // Request creation fails before preparing any omission config, so no worker batch is dispatched.
    assert.throws(
      () =>
        captureAnalysisRequestSnapshot(
          { build: { rotation: [] }, patch: { id: 'current' } },
          {
            profession: mesmerAppAdapter.profession,
            createBuildContext: () => assert.fail('Configs must not be prepared.')
          }
        ).modifiers(baselineDps),
      /finite baseline DPS/
    );
  }

  assert.deepEqual(mergeModifierContributions(0, []), []);
});

test('modifier comparisons partition across a capped worker pool', () => {
  const comparisons = Array.from({ length: 8 }, (_, index) => ({ index }));

  assert.equal(modifierContributionWorkerCount(comparisons.length, 8), 3);
  assert.equal(modifierContributionWorkerCount(comparisons.length, 2), 1);
  assert.equal(modifierContributionWorkerCount(0, 8), 0);
  assert.deepEqual(
    partitionModifierComparisons(comparisons, 3).map((batch) => batch.map(({ index }) => index)),
    [
      [0, 3, 6],
      [1, 4, 7],
      [2, 5]
    ]
  );
  assert.deepEqual(
    mergeModifierContributions(100, [
      { scores: [{ id: 'low', name: 'Low', dpsWithoutModifier: 98 }] },
      { scores: [{ id: 'high', name: 'High', dpsWithoutModifier: 92 }] }
    ]).map(({ id }) => id),
    ['high', 'low']
  );
});

// Equal contributions keep the same display order when worker partitioning changes.
test('tied modifier contributions match main-thread order across worker counts', () => {
  const request = {
    rotation: [],
    baselineDps: 100,
    comparisons: ['z', 'a', 'm', 'b'].map((id) => ({ modifier: { id, label: id }, config: { dps: 80 } }))
  };
  const simulate = (_rotation, config) => config;
  const expected = calculateContributionComparisons(request, simulate);
  assert.deepEqual(
    expected.map(({ id }) => id),
    ['a', 'b', 'm', 'z']
  );
  for (const count of [1, 2, 3]) {
    const batches = partitionModifierComparisons(request.comparisons, count).map((comparisons) =>
      calculateContributionBatch({ ...request, comparisons }, simulate)
    );
    assert.deepEqual(mergeModifierContributions(request.baselineDps, batches), expected);
  }
});

test('shared contribution comparisons omit deltas that render as zero', () => {
  const simulate = (_rotation, config) => ({ dps: config.dps });
  const comparisons = [
    ['tiny-positive', 'Tiny positive', 99.6],
    ['tiny-negative', 'Tiny negative', 100.4],
    ['positive', 'Positive', 99.4],
    ['negative', 'Negative', 100.6]
  ].map(([id, label, dps]) => ({
    modifier: { id, label },
    config: { dps }
  }));

  const contributions = calculateContributionComparisons(
    {
      rotation: [],
      baselineDps: 100,
      comparisons
    },
    simulate
  );

  assert.deepEqual(
    contributions.map((contribution) => contribution.id),
    ['positive', 'negative']
  );
  assert.ok(contributions[0].dpsIncrease > 0.5);
  assert.ok(contributions[1].dpsIncrease < -0.5);
});

test('core attribute calculation does not apply Mesmer build rules', () => {
  const build = createDefaultBuild();
  const common = calculateCommonAttributes(build);
  const mesmer = calcAttributes(build, [{ id: 10232, name: 'Signet of Domination' }]);

  assert.equal(common.activeTraits, undefined);
  assert.equal(common.attributes['Condition Damage'].traits, 0);
  assert.equal(mesmer.attributes['Condition Damage'].final - common.attributes['Condition Damage'].final, 180);
});

test('every Celestial slot grants equal Vitality and Healing Power', () => {
  // Celestial grants both attributes at the same value as its other slot attributes.
  for (const [slot, stats] of Object.entries(GEAR_STATS.Celestial)) {
    assert.equal(stats.Vitality, stats.Power, `${slot} Vitality`);
    assert.equal(stats['Healing Power'], stats.Power, `${slot} Healing Power`);
  }
});

test('a Celestial helm contributes Vitality and Healing Power before utility conversion', () => {
  // Isolate one item so missing gear stats cannot hide behind profession or upgrade bonuses.
  const common = calculateCommonAttributes({
    gear: { Helm: 'Celestial' },
    utility: 'Magnanimous Tuning Crystal'
  });
  const { attributes } = common;
  const resolved = resolveAttributeEffects(common.commonContext, []);

  assert.equal(attributes.Vitality.gear, 30);
  assert.equal(attributes.Vitality.final, 1030);
  assert.equal(attributes['Healing Power'].gear, 30);
  assert.equal(attributes['Healing Power'].final, 30);
  assert.equal(resolved.utilityAttributes['Condition Damage'], 62);
  assert.equal(attributes['Condition Damage'].final + resolved.utilityAttributes['Condition Damage'], 92);
});

test('Potent Master Tuning Crystal converts Precision and Expertise to Condition Damage', () => {
  // A single Viper item supplies both conversion sources and keeps utility bonuses out of the source pool.
  const build = { gear: { Helm: "Viper's" } };
  const base = calculateCommonAttributes(build).attributes;
  const common = calculateCommonAttributes({ ...build, utility: 'Potent Master Tuning Crystal' });
  const { attributes } = common;
  const resolved = resolveAttributeEffects(common.commonContext, []);
  assert.equal(
    resolved.utilityAttributes['Condition Damage'],
    Math.round(base.Precision.final * 0.03) + Math.round(base.Expertise.final * 0.08)
  );
  assert.equal(attributes.Precision.final, base.Precision.final);
  assert.equal(attributes.Expertise.final, base.Expertise.final);
});

test('attributes are derived from selected gear instead of user-entered stats', () => {
  const berserker = createDefaultBuild();
  const berserkerStats = calcAttributes(berserker, []).attributes;

  assert.equal(berserkerStats.Power.final, 2880);
  assert.equal(berserkerStats.Precision.final, 1961);

  const viper = structuredClone(berserker);

  for (const slot of Object.keys(viper.gear)) viper.gear[slot] = "Viper's";
  const viperStats = calcAttributes(viper, []).attributes;

  assert.ok(viperStats.Power.final < berserkerStats.Power.final);
  assert.ok(viperStats['Condition Damage'].final > berserkerStats['Condition Damage'].final);
  assert.ok(viperStats.Expertise.final > berserkerStats.Expertise.final);
});

test('two-handed weapons use one 2H item stat budget', () => {
  const oneHanded = createDefaultBuild();
  const twoHanded = structuredClone(oneHanded);

  twoHanded.weapons = ['Greatsword', ''];
  const one = calcAttributes(oneHanded, []).attributes;
  const two = calcAttributes(twoHanded, []).attributes;

  assert.equal(two.Power.final, one.Power.final + 1);
  assert.equal(two.Precision.final, one.Precision.final - 1);
});

test('alternate two-handed weapons use the 2H stat budget for set two', () => {
  const build = createDefaultBuild();

  build.alternateWeapons = ['Spear', ''];
  const first = calcAttributes(build, [], 1).attributes;
  const second = calcAttributes(build, [], 2).attributes;

  assert.equal(second.Power.final, first.Power.final + 1);
  assert.equal(second.Precision.final, first.Precision.final - 1);
});

test('the default build persists a complete alternate weapon set', () => {
  const build = createDefaultBuild();

  assert.deepEqual(build.weapons, ['Dagger', 'Sword']);
  assert.deepEqual(build.alternateWeapons, ['Spear', '']);
  assert.deepEqual(build.weaponSigils, [
    ['Force', 'Accuracy'],
    ['Force', 'Accuracy']
  ]);
  assert.equal(build.assumptions.targetSkillActivationsPerSecond, 0);
  assert.equal(build.assumptions.protection, true);
  assert.equal(build.assumptions.resolution, true);
  assert.equal(build.assumptions.regeneration, true);
  assert.equal(build.assumptions.swiftness, true);
  assert.equal(build.assumptions.aegis, true);
});

test('saved sigils preserve each weapon set selection', () => {
  const build = replaceBuild({
    weaponSigils: [
      ['Bursting', 'Malice'],
      ['Force', 'Impact']
    ]
  });

  assert.deepEqual(build.weaponSigils, [
    ['Bursting', 'Malice'],
    ['Force', 'Impact']
  ]);
});

test('duplicate saved sigils are normalized independently in each weapon set', () => {
  const build = replaceBuild({
    weaponSigils: [
      ['Force', 'Force'],
      ['Bursting', 'Bursting']
    ]
  });

  assert.equal(new Set(build.weaponSigils[0]).size, 2);
  assert.equal(new Set(build.weaponSigils[1]).size, 2);
  assert.equal(build.weaponSigils[0][0], 'Force');
  assert.equal(build.weaponSigils[1][0], 'Bursting');
});

test('choosing an equipped sigil swaps slots instead of creating a duplicate', () => {
  const build = createDefaultBuild();

  setWeaponSigil(build, 0, 1, 'Force');
  assert.deepEqual(build.weaponSigils[0], ['Accuracy', 'Force']);
});

test('attribute calculation shows sigil bonuses from the chosen weapon set', () => {
  const build = createDefaultBuild();

  build.alternateWeapons = ['Dagger', 'Sword'];
  build.weaponSigils = [
    ['Force', 'Malice'],
    ['Accuracy', 'Agony']
  ];
  const firstSet = calcAttributes(build, [], 1).attributes;
  const secondSet = calcAttributes(build, [], 2).attributes;

  assert.equal(secondSet['Critical Chance'].final - firstSet['Critical Chance'].final, 7);
  assert.equal(firstSet['Condition Duration'].final - secondSet['Condition Duration'].final, 10);
});

test('a duplicate sigil contributes its stat bonus only once', () => {
  const duplicate = createDefaultBuild();

  duplicate.weaponSigils[0] = ['Accuracy', 'Accuracy'];
  const valid = createDefaultBuild();

  valid.weaponSigils[0] = ['Accuracy', 'Force'];

  assert.equal(
    calcAttributes(duplicate, [], 1).attributes['Critical Chance'].final,
    calcAttributes(valid, [], 1).attributes['Critical Chance'].final
  );
});

test('simulation config aggregates each weapon set sigils independently', () => {
  const build = createDefaultBuild();

  build.weaponSigils = [
    ['Force', 'Accuracy'],
    ['Bursting', 'Malice']
  ];
  const config = mesmerAppAdapter
    .createBuildContext({
      analysis: { needsPatchComparison: () => false, state: { results: null } },
      build,
      transitionDelays: normalizeTransitionDelays(),
      patch: mesmerAppAdapter.profession.resolvePatch({ id: 'current' })
    })
    .simulationConfig();

  assert.equal(config.sigilSets[0].strikeAdd, 0.05);
  assert.equal(config.sigilSets[0].criticalChanceBonus, 7);
  assert.equal(config.sigilSets[1].conditionAdd, 0.05);
  assert.equal(config.sigilSets[1].conditionDurationBonus, 10);
  assert.equal(config.target.activatingSkills, false);
  assert.equal(config.target.confusionActivationsPerSecond, 0);
  assert.equal(config.target.health, 4000000);
  assert.equal(config.target.conditions.Vulnerability, 25);
  assert.equal(config.target.conditions.Slow, true);
  assert.equal(config.target.conditions.Bleeding, 1);
  assert.equal(config.target.conditions.Torment, 1);
  assert.equal(config.target.conditions.Confusion, 1);
  assert.equal(config.boons.protection, true);
  assert.equal(config.boons.resolution, true);
  assert.equal(config.boons.regeneration, true);
  assert.equal(config.boons.swiftness, true);
  assert.equal(config.boons.aegis, true);
});

test('shared build finalization applies deltas and rebuilds derived stats', () => {
  const common = calculateCommonAttributes(createDefaultBuild());
  const original = structuredClone(common.attributes);
  const activeTraits = [{ id: 1, name: 'Test Trait' }];
  const result = finalizeBuildAttributes(common, {
    attributeSeed: attributeSeedFromCommon(common),
    activeTraits,
    reinforcedArmorStats: { Vitality: Math.round(common.commonContext.conversionPool.Vitality * 0.05) },
    traitStats: {
      Power: 10,
      Precision: 21,
      Ferocity: 15,
      Concentration: 15,
      Expertise: 15
    },
    traitDurations: {
      'Boon Duration': 2,
      'Condition Duration': 3,
      'Burning Duration': 4
    },
    traitCriticalChance: 5
  });

  assert.equal(result.commonContext, undefined);
  assert.equal(result.activeTraits, activeTraits);
  assert.deepEqual(common.attributes, original);
  assert.equal(result.attributes.Power.traits, 10);
  assert.equal(result.attributes.Power.final, original.Power.final + 10);
  assert.equal(result.attributes['Critical Chance'].final, original['Critical Chance'].final + 6);
  assert.equal(result.attributes['Critical Damage'].final, original['Critical Damage'].final + 1);
  assert.equal(result.attributes['Boon Duration'].final, original['Boon Duration'].final + 3);
  assert.equal(result.attributes['Condition Duration'].final, original['Condition Duration'].final + 4);
  assert.equal(result.attributes['Burning Duration'].traits, 4);
});

test('additive damage sigils sum into one modifier bucket', () => {
  const sigils = aggregateSigilSet(['Force', 'Impact']);

  assert.equal(sigils.strikeAdd, 0.08);
});

test('Mesmer browser simulations allow weapons from other specializations', () => {
  const build = createDefaultBuild();

  build.specializations[2] = { name: 'Mirage', traits: '1-1-1' };
  build.weapons = ['Dagger', 'Sword'];
  build.alternateWeapons = ['Axe', 'Sword'];
  build.rotation = [
    ID.FLYING_CUTTER,
    ID.UNSTABLE_BLADESTORM,
    mesmerAppAdapter.profession.catalog.skillsById.get(-3).id,
    ID.LINGERING_THOUGHTS,
    ID.AXES_OF_SYMMETRY
  ].map(cast);
  const app = {
    analysis: { needsPatchComparison: () => false, state: { results: null } },
    patch: mesmerAppAdapter.profession.resolvePatch({ id: 'current' }),
    build,
    attributeData: calcAttributes(build, [])
  };

  assert.deepEqual(
    mesmerAppAdapter
      .calculateBaselineSimulation(
        captureAnalysisFixture(app, mesmerAppAdapter).baseline({ collectChartData: false, comparePatch: false })
      )
      .result.steps.filter((step) => step.invalid)
      .map((step) => step.skillName),
    []
  );
});

test('simulation config preserves non-sigil condition duration bonuses', () => {
  const build = createDefaultBuild();

  build.rune = 'Trapper';
  build.weaponSigils = [
    ['Bursting', 'Demons'],
    ['Bursting', 'Demons']
  ];
  const config = mesmerAppAdapter
    .createBuildContext({
      analysis: { needsPatchComparison: () => false, state: { results: null } },
      build,
      transitionDelays: normalizeTransitionDelays(),
      patch: mesmerAppAdapter.profession.resolvePatch({ id: 'current' })
    })
    .simulationConfig();

  assert.equal(config.attributeInputs.weaponSets[0].commonTotals.conditionDurationBonus, 15);
  assert.ok(
    Object.values(config.attributeInputs.weaponSets[0].commonTotals.conditionDurationBonuses).every(
      (value) => value === 0
    )
  );
  assert.equal(config.sigilSets[0].conditionDurationBonuses.Torment, 20);
});

test('Mesmer runtime includes Malicious Sorcery once through panel-derived stats', () => {
  const build = createDefaultBuild();

  build.specializations.find((spec) => spec.name === 'Illusions').traits = '1-2-3';
  const attributeData = calcAttributes(build, []);
  const config = mesmerAppAdapter
    .createBuildContext({
      analysis: { needsPatchComparison: () => false, state: { results: null } },
      build,
      transitionDelays: normalizeTransitionDelays(),
      patch: mesmerAppAdapter.profession.resolvePatch({ id: 'current' })
    })
    .simulationConfig();

  assert.equal(attributeData.attributes['Confusion Duration'].traits, 25);
  assert.equal(config.attributeInputs.weaponSets[0].commonTotals.conditionDurationBonuses.Confusion, 0);
  const query = createGw2CombatQuery({
    profession: mesmerAppAdapter.profession.runtimeFor(config),
    config,
    skillOnCooldown: () => false,
    events: []
  });
  assert.equal(query.statsAt(0).conditionDurationBonuses.Confusion, 25);
});

test('simulation config exposes the selected target skill activation rate', () => {
  const build = createDefaultBuild();

  build.assumptions.targetSkillActivationsPerSecond = 1.25;
  const config = mesmerAppAdapter
    .createBuildContext({
      analysis: { needsPatchComparison: () => false, state: { results: null } },
      build,
      transitionDelays: normalizeTransitionDelays(),
      patch: mesmerAppAdapter.profession.resolvePatch({ id: 'current' })
    })
    .simulationConfig();

  assert.equal(config.target.activatingSkills, true);
  assert.equal(config.target.confusionActivationsPerSecond, 1.25);
});

test('simulation config does not multiply duplicate sigil effects', () => {
  const build = createDefaultBuild();

  build.weaponSigils[0] = ['Force', 'Force'];
  const config = mesmerAppAdapter
    .createBuildContext({
      analysis: { needsPatchComparison: () => false, state: { results: null } },
      build,
      transitionDelays: normalizeTransitionDelays(),
      patch: mesmerAppAdapter.profession.resolvePatch({ id: 'current' })
    })
    .simulationConfig();

  assert.equal(config.sigilSets[0].strikeAdd, 0.05);
});

test('modifier contributions compare the active build against each modifier removed', () => {
  const build = createDefaultBuild();

  build.rotation = [cast(ID.BLADECALL)];
  build.relic = '';
  build.selectedSkillIds = {};
  const app = {
    analysis: { needsPatchComparison: () => false, state: { results: null } },
    patch: mesmerAppAdapter.profession.resolvePatch({ id: 'current' }),
    build,
    attributeData: calcAttributes(build, []),
    attributeWeaponSet: 1,
    activeCatalog: {
      skills: []
    }
  };
  const contributions = mesmerAppAdapter.calculateModifierContributions(
    modifierContributionRequest(app, mesmerAppAdapter)
  );
  const names = new Set(contributions.map((entry) => entry.name));

  assert.equal(names.has('Might'), true);
  assert.equal(names.has('Vulnerability'), true);
  assert.equal(names.has('Sigil of Force'), true);
  assert.ok(contributions.every((entry) => Number.isFinite(entry.dpsIncrease) && Number.isFinite(entry.pctIncrease)));
});

test('Accuracy comparisons remove its attribute and one-strike critical chance bonuses', () => {
  const build = createDefaultBuild();
  // A chance increase has positive expected damage even if one sampled hit keeps the same outcome.
  build.assumptions.criticalDamageMode = 'averaged';

  build.rotation = [cast(ID.BLADECALL)];
  build.relic = '';
  build.food = '';
  build.selectedSkillIds = {};
  build.weaponSigils = [
    ['Force', 'Accuracy'],
    ['Force', 'Accuracy']
  ];
  const attributeData = calcAttributes(build, []);
  const withoutAccuracy = calcAttributes(build, [], 1, null, 'Accuracy');
  const app = {
    analysis: { needsPatchComparison: () => false, state: { results: null } },
    patch: mesmerAppAdapter.profession.resolvePatch({ id: 'current' }),
    build,
    attributeData,
    attributeWeaponSet: 1,
    activeCatalog: {
      skills: []
    }
  };
  const request = modifierContributionRequest(app, mesmerAppAdapter);
  const comparison = request.comparisons.find(({ modifier }) => modifier.id === 'Sigil:Accuracy');
  const contribution = mesmerAppAdapter
    .calculateModifierContributions(request)
    .find(({ id }) => id === 'Sigil:Accuracy');

  assert.equal(
    attributeData.attributes['Critical Chance'].final - withoutAccuracy.attributes['Critical Chance'].final,
    7
  );
  assert.equal(comparison.config.sigilSets[0].criticalChanceBonus, 0);
  assert.ok(contribution.dpsIncrease > 0);
});

test('food comparisons remove both nourishment procs and attribute bonuses', () => {
  const build = createDefaultBuild();

  build.rotation = [cast(ID.BLADECALL)];
  build.relic = '';
  build.food = 'Plate of Coq Au Vin with Salsa';
  build.selectedSkillIds = {};
  const app = {
    analysis: { needsPatchComparison: () => false, state: { results: null } },
    patch: mesmerAppAdapter.profession.resolvePatch({ id: 'current' }),
    build,
    attributeData: calcAttributes(build, []),
    attributeWeaponSet: 1,
    activeCatalog: {
      skills: []
    }
  };
  const request = modifierContributionRequest(app, mesmerAppAdapter);
  const comparison = request.comparisons.find(({ modifier }) => modifier.id === `Food:${build.food}`);
  const contribution = mesmerAppAdapter
    .calculateModifierContributions(request)
    .find(({ id }) => id === `Food:${build.food}`);

  const baselineTotals = captureAnalysisFixture(app, mesmerAppAdapter).baseline({
    collectChartData: false,
    comparePatch: false
  }).baseConfig.attributeInputs.weaponSets[0].commonTotals;
  const removedTotals = comparison.config.attributeInputs.weaponSets[0].commonTotals;
  assert.equal(comparison.config.food, '');
  assert.ok(removedTotals.power < baselineTotals.power);
  assert.ok(removedTotals.precision < baselineTotals.precision);
  assert.ok(contribution.dpsIncrease > 0);
});

test('interactive simulation leaves contribution passes to the background worker', () => {
  const build = createDefaultBuild();

  build.rotation = [cast(ID.BLADECALL)];
  build.relic = '';
  build.selectedSkillIds = {};
  const app = {
    analysis: { needsPatchComparison: () => false, state: { results: null } },
    patch: mesmerAppAdapter.profession.resolvePatch({ id: 'current' }),
    build,
    attributeData: calcAttributes(build, []),
    attributeWeaponSet: 1,
    activeCatalog: {
      skills: []
    }
  };

  const { result } = mesmerAppAdapter.calculateBaselineSimulation(
    captureAnalysisFixture(app, mesmerAppAdapter).baseline({ collectChartData: false, comparePatch: false })
  );

  assert.equal(result.contributions, undefined);

  // The completed interactive baseline supplies the score every contribution pass compares against.
  const request = structuredClone(captureAnalysisFixture(app, mesmerAppAdapter).modifiers(result.dps));
  const contributions = mesmerAppAdapter.calculateModifierContributions(request);

  // DPS-only comparisons must retain the same modifier deltas as the chart-producing simulation.
  assert.deepEqual(
    contributions,
    calculateContributionComparisons(request, (rotation, config) =>
      simulateGw2({ profession: mesmerAppAdapter.profession, rotation, config })
    )
  );
  assert.deepEqual(
    contributions,
    mesmerAppAdapter.calculateModifierContributions(captureAnalysisFixture(app, mesmerAppAdapter).modifiers(result.dps))
  );
});

test('saved builds fall back when their relic is no longer available', () => {
  assert.equal(replaceBuild({ relic: 'Krait' }).relic, 'Thief');
  assert.equal(replaceBuild({ relic: 'Brawler' }).relic, 'Brawler');
  assert.equal(replaceBuild({ relic: 'Claw' }).relic, 'Claw');
});

// Worker scoring and merging retain boon identity even when row IDs and labels cannot identify the boon.
test('modifier comparisons preserve explicit boon identity through scoring and merging', () => {
  const request = {
    rotation: [],
    baselineDps: 100,
    comparisons: [{ modifier: { id: 'opaque-row', type: 'Boon', boonId: 'might', label: 'Custom label' }, config: {} }]
  };
  const batch = calculateContributionBatch(request, () => ({ dps: 80 }));
  assert.deepEqual(mergeModifierContributions(100, [structuredClone(batch)]), [
    { id: 'opaque-row', name: 'Custom label', boonId: 'might', dpsIncrease: 20, pctIncrease: 25 }
  ]);
});
