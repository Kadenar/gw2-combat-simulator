import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateCommonAttributes, PRIMARY_ATTRIBUTES } from '@kadenar/gw2-build-calculator/attributes';

import { capturePaletteInput } from '#gw2/app/rotation/palette/input.js';
import { queryWeaponSkills } from '#gw2/app/rotation/palette/model.js';
import { normalizeTransitionDelays } from '#gw2/platform/execution/transition-lockouts.js';
import { simulateGw2 } from '#gw2/platform/simulation/simulate.js';
import { elementalistAppAdapter } from '#gw2/professions/elementalist/app/app-definition.js';
import { engineerAppAdapter } from '#gw2/professions/engineer/app/app-definition.js';

// The same persistent bonus must reach both combat sets, derived stats, conversions, and modifier comparisons.
for (const adapter of [elementalistAppAdapter, engineerAppAdapter]) {
  test(`${adapter.id} preserves inactive equipment and applies max stacking sigils to both sets`, () => {
    const build = adapter.toApplicationBuild({
      ...adapter.profession.createBuildDefaults(),
      alternateWeapons: adapter.id === 'elementalist' ? ['Staff', ''] : ['Pistol', 'Shield'],
      weaponSigils: [
        ['Force', 'Accuracy'],
        ['Corruption', 'Accuracy']
      ],
      startingWeaponSet: 2
    });
    assert.equal(build.startingWeaponSet, 2);
    const bonuses = {
      Bloodlust: { Power: 250 },
      Corruption: { 'Condition Damage': 250 },
      Cruelty: { Ferocity: 250 },
      Stars: Object.fromEntries(PRIMARY_ATTRIBUTES.map((stat) => [stat, 50]))
    };
    for (const [sigil, stats] of Object.entries(bonuses)) {
      build.weaponSigils[1][0] = sigil;
      assert.deepEqual(adapter.toApplicationBuild(build).weaponSigils, build.weaponSigils);
      for (const weaponSet of [1, 2]) {
        const result = calculateCommonAttributes(build, { weaponSet });
        const removed = calculateCommonAttributes(build, { weaponSet, disabledSigil: sigil });
        for (const stat of PRIMARY_ATTRIBUTES) {
          const bonus = stats[stat] || 0;
          assert.equal(result.attributes[stat].sigils, bonus, `${sigil}: ${stat}`);
          assert.equal(removed.attributes[stat].sigils, 0);
          assert.equal(result.commonContext.conversionPool[stat] - removed.commonContext.conversionPool[stat], bonus);
        }
      }

      const app = {
        analysis: { needsPatchComparison: () => false, state: { results: null } },
        patch: adapter.profession.resolvePatch(),
        build,
        adapter,
        profession: adapter.profession,
        attributeWeaponSet: 1,
        activeCatalog: adapter.profession.catalog
      };
      app.attributeData = adapter
        .createBuildContext({
          analysis: { needsPatchComparison: () => false, state: { results: null } },
          build: app.build,
          transitionDelays: normalizeTransitionDelays(app.simulationSettings?.transitionDelays),
          patch: adapter.profession.resolvePatch({ id: app.patch.id ?? 'current' })
        })
        .attributes(app.attributeWeaponSet === 2 ? 2 : 1);
      const without = adapter
        .createBuildContext({
          analysis: { needsPatchComparison: () => false, state: { results: null } },
          build: app.build,
          transitionDelays: normalizeTransitionDelays(),
          disabledModifier: { type: 'Sigil', name: sigil },
          patch: adapter.profession.resolvePatch({ id: 'current' })
        })
        .simulationConfig();
      const baseline = adapter
        .createBuildContext({
          analysis: { needsPatchComparison: () => false, state: { results: null } },
          build: app.build,
          transitionDelays: normalizeTransitionDelays(app.simulationSettings?.transitionDelays),
          patch: adapter.profession.resolvePatch({ id: app.patch.id ?? 'current' })
        })
        .simulationConfig();
      const field = { Bloodlust: 'power', Corruption: 'conditionDamage', Cruelty: 'ferocity', Stars: 'precision' }[
        sigil
      ];
      for (const set of [0, 1])
        assert.ok(
          baseline.attributeInputs.weaponSets.map((seed) => seed.commonTotals)[set][field] >
            without.attributeInputs.weaponSets.map((seed) => seed.commonTotals)[set][field]
        );
    }

    const stars = calculateCommonAttributes(build);
    const removed = calculateCommonAttributes(build, { disabledSigil: 'Stars' });
    assert.ok(
      Math.abs(stars.attributes['Critical Damage'].final - removed.attributes['Critical Damage'].final - 50 / 15) < 1e-9
    );
    assert.ok(
      Math.abs(
        stars.attributes['Condition Duration'].final - removed.attributes['Condition Duration'].final - 50 / 15
      ) < 1e-9
    );
  });

  test(`${adapter.id} retains skills on both equipped sets while bar changes preserve the active set`, () => {
    const build = adapter.toApplicationBuild({
      ...adapter.profession.createBuildDefaults(),
      alternateWeapons: adapter.id === 'elementalist' ? ['Staff', ''] : ['Pistol', 'Shield']
    });
    const app = {
      analysis: { needsPatchComparison: () => false, state: { results: null } },
      patch: adapter.profession.resolvePatch(),
      adapter,
      build,
      profession: adapter.profession,
      activeCatalog: adapter.profession.catalog,
      attributeWeaponSet: 1
    };
    for (const set of [1, 2]) {
      build.startingWeaponSet = set;
      // Equipment enumeration supports precombat swapping and isolated previews for either starting set.
      assert.ok(queryWeaponSkills(capturePaletteInput(app), set === 1 ? 2 : 1).length > 0);
      assert.ok(queryWeaponSkills(capturePaletteInput(app), set).length > 0);
    }

    app.attributeData = adapter
      .createBuildContext({
        analysis: { needsPatchComparison: () => false, state: { results: null } },
        build: app.build,
        transitionDelays: normalizeTransitionDelays(app.simulationSettings?.transitionDelays),
        patch: adapter.profession.resolvePatch({ id: app.patch.id ?? 'current' })
      })
      .attributes(app.attributeWeaponSet === 2 ? 2 : 1);
    const result = simulateGw2({
      profession: adapter.profession,
      rotation:
        adapter.id === 'engineer'
          ? ['__combat_start', 'Grenade Kit', 'Swap Weapons']
          : ['__combat_start', 'Fire Attunement'],
      config: adapter
        .createBuildContext({
          analysis: { needsPatchComparison: () => false, state: { results: null } },
          build: app.build,
          transitionDelays: normalizeTransitionDelays(app.simulationSettings?.transitionDelays),
          patch: adapter.profession.resolvePatch({ id: app.patch.id ?? 'current' })
        })
        .simulationConfig()
    });
    assert.deepEqual(result.warnings, []);
    assert.equal(result.planningState.activeWeaponSet, 2);
    assert.equal(
      result.events.some((event) => event.type === 'weapon_set'),
      false
    );
  });
}

test('stacking sigils require an equipped socket and only the first stacking type contributes', () => {
  const build = elementalistAppAdapter.toApplicationBuild(elementalistAppAdapter.profession.createBuildDefaults());
  build.weaponSigils = [
    ['Force', 'Accuracy'],
    ['Bloodlust', 'Cruelty']
  ];
  assert.equal(calculateCommonAttributes(build).attributes.Power.sigils, 0);
  build.alternateWeapons = ['Staff', ''];
  let result = calculateCommonAttributes(build);
  assert.equal(result.attributes.Power.sigils, 250);
  assert.equal(result.attributes.Ferocity.sigils, 0);
  build.weaponSigils[0][0] = 'Bloodlust';
  assert.equal(calculateCommonAttributes(build).attributes.Power.sigils, 250);
  build.weaponSigils = [
    ['Force', 'Accuracy'],
    ['Force', 'Cruelty']
  ];
  assert.equal(calculateCommonAttributes(build).attributes.Ferocity.sigils, 250);
  build.alternateWeapons = ['Scepter', ''];
  result = calculateCommonAttributes(build);
  assert.equal(result.attributes.Ferocity.sigils, 0);
});
