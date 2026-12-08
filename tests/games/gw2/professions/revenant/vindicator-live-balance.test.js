import assert from 'node:assert/strict';
import test from 'node:test';

import { SHARED_SKILL_IDS } from '#gw2/platform/skills/shared-actions.js';
import { profession } from '#gw2/professions/revenant/build/context.js';
import { REVENANT_SKILL_IDS as SKILL, REVENANT_TRAIT_IDS as TRAIT } from '#gw2/professions/revenant/data/ids.js';
import { effectiveRevenantEnergyCost } from '#gw2/professions/revenant/energy-cost.js';
import { revenantProfession } from '#gw2/professions/revenant/profession.js';
import { selectedTraits } from '#gw2/professions/shared/trait-data.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';
import { withProfile, withSkill } from '#tests/helpers/catalog-overrides.js';
import { observedRuntime, planningFixture } from '#tests/helpers/observed-runtime.js';
import { runRevenant } from '#tests/helpers/revenant-simulation.js';

const patchId = 'current';
const live = profession.resolvePatch({ id: 'current' });
const config = { specialization: 'Vindicator', patchId };
const run = (rotation, overrides = {}) => runRevenant(rotation, { ...config, ...overrides }, { profession });

test('Vindicator owns the Archemorus gate for numeric and string trait IDs', () => {
  // Raw build representations must reach the same trait lookup and specialization denial.
  for (const selectedTraitIds of [[], [TRAIT.FRIEND_OF_THE_LUXONS], [String(TRAIT.FRIEND_OF_THE_LUXONS)]]) {
    const state = planningFixture(revenantProfession, { specialization: 'Vindicator', selectedTraitIds });
    const verdict = state.availability[SKILL.ARCHEMORUS_STRIKE];
    assert.equal(verdict.ready, selectedTraitIds.length > 0);

    if (!verdict.ready) assert.equal(verdict.code, 'revenant.friend-of-the-luxons-required');
  }
});

// Starting endurance is a fixture-only input; a non-damaging swap keeps the precombat case out of combat.
test('Balance in Discord grants selected endurance once per swap and respects the cap', () => {
  for (const combat of [false, true]) {
    const rotation = [...(combat ? ['__combat_start'] : []), 'Swap Legends'];
    const baseline = run(rotation, { initialEndurance: 30 });
    for (const amount of [0, 10, 25, 100]) {
      const result = runRevenant(
        rotation,
        { ...config, initialEndurance: 30, selectedTraitIds: [TRAIT.BALANCE_IN_DISCORD] },
        { catalog: (catalog) => withProfile(catalog, TRAIT.BALANCE_IN_DISCORD, { resourceGain: amount }) }
      );
      assert.deepEqual(result.warnings, []);
      assert.equal(result.planningState.profession[STATE.COMBAT_BEGAN_AT] !== null, combat);
      assert.equal(
        result.planningState.profession[STATE.ENDURANCE].value,
        Math.min(100, baseline.planningState.profession[STATE.ENDURANCE].value + (combat ? amount : 0))
      );
    }

    const liveResult = run(rotation, {
      patchId: 'current',
      initialEndurance: 30,
      selectedTraitIds: [TRAIT.BALANCE_IN_DISCORD]
    });
    assert.equal(
      liveResult.planningState.profession[STATE.ENDURANCE].value,
      Math.min(100, baseline.planningState.profession[STATE.ENDURANCE].value + (combat ? 50 : 0))
    );
  }

  const full = run(['Swap Legends'], { selectedTraitIds: [TRAIT.BALANCE_IN_DISCORD] });
  assert.deepEqual(full.warnings, []);
  assert.equal(full.planningState.profession[STATE.ENDURANCE].value, 100);
  const noSwap = run(['Dodge', { type: 'cast', skillId: 62757 }], { selectedTraitIds: [TRAIT.BALANCE_IN_DISCORD] });
  assert.equal(
    noSwap.planningState.profession[STATE.ENDURANCE].value,
    run(['Dodge', { type: 'cast', skillId: 62757 }]).planningState.profession[STATE.ENDURANCE].value
  );
});

test('Rise to the Occasion follows endurance, ownership and its selected profile', () => {
  for (const bonus of [0, 0.1, 0.25]) {
    const catalog = withProfile(live.catalog, TRAIT.RISE_TO_THE_OCCASION, { damageIncrease: bonus });
    for (const [endurance, actorType, selectedTraitIds, expected] of [
      [99, 'player', [TRAIT.RISE_TO_THE_OCCASION], 1 + bonus],
      [100, 'player', [TRAIT.RISE_TO_THE_OCCASION], 1],
      [0, 'summon', [TRAIT.RISE_TO_THE_OCCASION], 1],
      [0, 'player', [], 1]
    ]) {
      const selected = { ...config, selectedTraitIds };
      const native = profession.resolveProfession(selected);
      const context = {
        catalog,
        config: selected,
        time: 0,
        event: { actorType },
        runtime: {
          profession: { core: { endurance: { value: endurance, maximum: 100, updatedAt: 0, unitsPerSecond: 0 } } }
        }
      };
      assert.equal(native.calculations.modifyStrikeDamage(context, 1), expected);
      assert.equal(native.calculations.modifyConditionDamage({ ...context, condition: 'Burning' }, 1), 1);
    }
  }
});

// Master-row choices still select the native landing and its boons independently of the new grandmasters.
test('moved dodge traits and adept Energy Meld traits remain functional in live data', () => {
  for (const [choices, landing] of [
    ['1-1-1', 'Death Drop'],
    ['2-2-2', 'Imperial Impact'],
    ['3-3-3', "Saint's Shield"]
  ]) {
    const build = { specializations: [{ name: 'Vindicator', traits: choices }] };
    const ids = selectedTraits(live.catalog, build.specializations).map(({ id }) => id);
    const result = run(['Dodge', { type: 'cast', skillId: 62757 }, 'Dodge'], {
      selectedTraitIds: ids,
      initialEnergy: 100
    });
    assert.deepEqual(result.warnings, []);

    // Landing damage retains the shared input identity but carries the selected attack's artwork.
    const damage = result.breakdown.find((entry) => entry.name === landing && entry.strikeDamage > 0);

    if (landing !== "Saint's Shield") {
      assert.ok(damage);
      const profile = live.catalog.skills.find((skill) => skill.name === landing);
      assert.equal(damage.skillId, SHARED_SKILL_IDS.DODGE);
      assert.equal(damage.icon, profile.icon);
    }

    if (choices.startsWith('1')) assert.equal(result.planningState.profession[STATE.REAVERS_CURSE_UNTIL], 0);

    if (choices.startsWith('2'))
      assert.equal(
        effectiveRevenantEnergyCost(
          {
            catalog: live.catalog,
            specialization: 'Vindicator',
            time: 0,
            state: {},
            traits: new Set(ids)
          },
          live.catalog.skillsById.get(SKILL.ENERGY_MELD)
        ),
        0
      );

    if (choices.startsWith('3')) assert.ok(result.events.some((event) => event.kind === 'vigor'));
  }
});

// The grandmaster unlock is independent of Alliance, including with no energy, and cancellation grants no bonus.
test("Archemorus's Strike requires Friend of the Luxons and works outside Alliance", () => {
  for (const selected of [false, true]) {
    const groups = profession.ui.paletteGroups({
      specialization: 'Vindicator',
      catalog: live.catalog,
      build: { specializations: [{ name: 'Vindicator', traits: selected ? '1-1-1' : '1-1-2' }] }
    });
    assert.equal(
      groups.some((group) => group.skillIds.includes(SKILL.ARCHEMORUS_STRIKE)),
      selected
    );
    const result = run(["Archemorus's Strike"], {
      initialEnergy: 0,
      selectedTraitIds: selected ? [TRAIT.FRIEND_OF_THE_LUXONS] : []
    });
    assert.equal(result.warnings.length, selected ? 0 : 1);
    assert.equal(
      result.events.some((event) => event.controlKind === 'knockdown'),
      selected
    );
    assert.equal(
      result.events.some((event) => event.kind === 'friend-of-the-luxons'),
      selected
    );

    if (!selected) assert.match(result.warnings[0].message, /Friend of the Luxons/);
    else {
      // The F4 attack uses profession strength even outside Alliance with no equipped weapon supplied.
      const strike = result.resolvedEvents.find((event) => event.type === 'damage');
      assert.equal(strike.weaponStrengthProfileId, 'nonweapon.profession-mechanic');
    }
  }

  const cancelled = run([{ name: "Archemorus's Strike", interruptMs: 0 }], {
    selectedTraitIds: [TRAIT.FRIEND_OF_THE_LUXONS]
  });
  assert.deepEqual(cancelled.warnings, []);
  assert.equal(
    cancelled.events.some((event) => event.kind === 'friend-of-the-luxons'),
    false
  );
});

// Short fixture casts isolate bonus refresh and expiry from native animation and recharge tuning.
test('Luxon activations refresh one bonus and unrelated skills leave its expiry unchanged', () => {
  const readings = [];
  const selected = { ...config, selectedTraitIds: [TRAIT.FRIEND_OF_THE_LUXONS] };
  const native = profession.resolveProfession(selected);
  const result = runRevenant(
    [
      "Archemorus's Strike",
      { type: 'wait', durationMs: 5000 },
      "Archemorus's Strike",
      { skillId: SKILL.ENERGY_MELD },
      { type: 'wait', durationMs: 11000 }
    ],
    selected,
    {
      catalog: (catalog) => withSkill(catalog, SKILL.ARCHEMORUS_STRIKE, { cooldown: 0, castTimeMs: 0 }),
      probes: [1, 6, 11, 15.000001].map((at) => [
        at,
        (runtime) => {
          for (const actorType of ['player', 'summon']) {
            const context = {
              catalog: live.catalog,
              config: selected,
              time: runtime.time,
              runtime,
              event: { actorType }
            };
            readings.push(native.calculations.modifyStrikeDamage(context, 1));
            assert.equal(native.calculations.modifyConditionDamage({ ...context, condition: 'Burning' }, 1), 1);
          }
        }
      ])
    }
  );
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(readings, [1.1, 1, 1.1, 1, 1.1, 1, 1, 1]);
  assert.equal(observedRuntime(result).combat.activeBuffStacks('friend-of-the-luxons', 16), 0);
});
