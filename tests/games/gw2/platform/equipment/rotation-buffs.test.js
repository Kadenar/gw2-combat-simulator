// Shared grants exercise accepted lifetimes, coexistence, equipment gates, and persistence.
import assert from 'node:assert/strict';
import test from 'node:test';

import { baseAttributeInputs } from '#gw2/platform/attributes/inputs.js';
import { normalizeRotation, validateRotationCommand } from '#gw2/platform/builds/rotation.js';
import { createGw2CombatQuery } from '#gw2/platform/combat-calculation/combat-query.js';
import { effectStateValue } from '#gw2/platform/combat/effect-state.js';
import { FOOD_BUFFS, foodBuffKind, SHARED_FGS_KIND } from '#gw2/platform/equipment/rotation-effects.js';
import { simulateGw2 } from '#gw2/platform/simulation/simulate.js';
import { createCanonicalCatalog } from '#gw2/platform/skills/catalog.js';
import { createWeaponSwapSkill } from '#gw2/platform/skills/shared-actions.js';
import { ELEMENTALIST_SKILL_IDS } from '#gw2/professions/elementalist/data/ids.js';
import { elementalistProfession } from '#gw2/professions/elementalist/profession.js';
import { guardianProfession } from '#gw2/professions/guardian/profession.js';
import { thiefProfession } from '#gw2/professions/thief/profession.js';
import { observedRuntime, observeGw2Runtime } from '#tests/helpers/observed-runtime.js';
import { defineTestProfession } from '#tests/helpers/profession.js';

const cast = (skillId) => ({ type: 'cast', skillId });
const wait = (durationMs) => ({ type: 'wait', durationMs });
const fgs = { type: 'buff', buff: 'fiery-greatsword' };
const held = (result) =>
  result.planningState.effects.some(
    (effect) => effect.kind === SHARED_FGS_KIND && effectStateValue(effect, result.planningState.atSeconds).count > 0
  );

for (const profession of [guardianProfession, elementalistProfession, thiefProfession]) {
  test(profession.id + ' can use shared FGS, then swap out without a pickup or equipment swap', () => {
    const config = {
      specialization: 'Core',
      primaryWeapon: 'Sword',
      attributeInputs: baseAttributeInputs({ power: 2000 })
    };
    const equipped = simulateGw2({ profession, config, rotation: [fgs, cast(5531)] });
    assert.deepEqual(equipped.warnings, []);
    assert.ok(equipped.strikeDamage > 0);
    assert.equal(held(equipped), true);
    const dropped = simulateGw2({ profession, config, rotation: [fgs, cast(-3), cast(5531)] });
    assert.equal(held(dropped), false);
    assert.equal(dropped.planningState.activeWeaponSet, 1);
    assert.ok(dropped.steps.find((step) => step.skillId === 5531).invalid);
    assert.equal(dropped.planningState.availability[5531].ready, false);
    const expired = simulateGw2({
      profession,
      config,
      rotation: [{ ...fgs, durationMs: 1000 }, wait(2000), cast(5531)]
    });
    assert.equal(held(expired), false);
    assert.ok(expired.steps.find((step) => step.skillId === 5531).invalid);
  });
}

test('shared FGS can be granted during combat and drop ignores ordinary weapon-swap recharge', () => {
  const config = { specialization: 'Core', primaryWeapon: 'Sword', weaponSet2Primary: 'Scepter' };
  const result = simulateGw2({
    profession: guardianProfession,
    config,
    rotation: [{ type: 'combat-start' }, cast(-3), fgs, cast(-3)]
  });
  assert.deepEqual(result.warnings, []);
  assert.equal(result.planningState.activeWeaponSet, 2);
  assert.equal(held(result), false);
  assert.equal(
    result.steps.at(-1).start,
    result.steps.find((step) => step.skillName === 'Shared Fiery Greatsword').start
  );
});

const fixture = defineTestProfession({
  id: 'shared-buffs',
  name: 'Shared buffs',
  catalog: createCanonicalCatalog({
    skills: [
      {
        id: 990001,
        name: 'Hit',
        type: 'Weapon',
        weapon: 'Sword',
        effects: [{ type: 'strike', coefficient: 1 }],
        castTimeMs: 0
      },
      {
        id: 990002,
        name: 'Blast',
        type: 'Weapon',
        weapon: 'Sword',
        comboFinishers: [{ ownerId: 'shared-buffs', finisherType: 'Blast' }],
        effects: [{ type: 'strike', coefficient: 1 }],
        castTimeMs: 0
      }
    ]
  })
});

// The ally field is an unowned combo field that player finishers use only while it lasts.
test('ally fire field combos with player finishers until it expires', () => {
  const field = { type: 'buff', buff: 'ally-fire-field', durationMs: 1000 };
  const fireCombos = (rotation) => {
    const result = observeGw2Runtime({ profession: fixture.runtimeFor({}), config: {}, rotation });
    assert.deepEqual(result.warnings, []);
    return result.events.filter((event) => event.type === 'combo' && event.fieldType === 'Fire').length;
  };

  assert.equal(fireCombos([field, cast(990002)]), 1);
  assert.equal(fireCombos([field, wait(2000), cast(990002)]), 0);
  assert.equal(fireCombos([cast(990002)]), 0);
});

// Shared grants must reach ordinary attacks before either partial or complete actor stat replacement.
for (const replace of [false, true]) {
  test(`rotation grants respect actor projections with replace=${replace}`, () => {
    const profession = defineTestProfession({
      id: 'projected-buffs',
      name: 'Projected buffs',
      attributeContributions: ({ event }) =>
        event?.sourceId === 'fixed'
          ? [{ transforms: [{ kind: 'project', replace, attributes: { power: 1700, conditionDamage: 300 } }] }]
          : []
    }).runtimeFor();
    const config = { attributeInputs: baseAttributeInputs({ power: 2100, conditionDamage: 800 }) };
    const fixed = { type: 'damage', actorType: 'player', source: 'Player', sourceId: 'fixed', at: 0 };
    const base = createGw2CombatQuery({ profession, config });
    for (const buff of ['fiery-greatsword', 'dragons-breath-bun']) {
      const result = observeGw2Runtime({
        profession,
        config,
        rotation: [{ type: 'buff', buff, durationMs: 1000 }, wait(2000)]
      });
      assert.deepEqual(result.warnings, []);
      const runtime = observedRuntime(result);
      const historical = createGw2CombatQuery({ profession, config, resolvedTimelineEvents: result.events });
      for (const statsAt of [
        (at, event) => runtime.query.statsAt(at, event, runtime),
        (at, event) => historical.statsAt(at, event)
      ]) {
        assert.ok(statsAt(0.5).power > base.statsAt(0.5).power);
        assert.deepEqual(statsAt(0.5, fixed), base.statsAt(0.5, fixed));
        assert.deepEqual(statsAt(2), base.statsAt(2));
      }
    }
  });
}

// Shared and native equips grant the same owner stats, including when a shared equip replaces a held conjure.
test('shared FGS matches native FGS without double granting held bonuses', () => {
  const config = {
    specialization: 'Core',
    selectedSkillIds: [ELEMENTALIST_SKILL_IDS.CONJURE_FIERY_GREATSWORD],
    attributeInputs: baseAttributeInputs({ power: 2100, conditionDamage: 800 })
  };
  const native = cast(ELEMENTALIST_SKILL_IDS.CONJURE_FIERY_GREATSWORD);
  const samples = [[native], [fgs], [native, fgs]].map((rotation) => {
    const result = observeGw2Runtime({ profession: elementalistProfession.runtimeFor(config), config, rotation });
    assert.deepEqual(result.warnings, []);
    const runtime = observedRuntime(result);
    return runtime.query.statsAt(runtime.time, null, runtime);
  });
  assert.deepEqual(samples[1], samples[0]);
  assert.deepEqual(samples[2], samples[0]);
});

// A kill recharges only skills on the current bar. The other weapon set and a form-replaced skill keep their recharge,
// while a skill waiting only on a resource stays on the bar.
test('sigil of frenzy recharges skills on the current bar once per internal cooldown', () => {
  const skill = (id, name, overrides) => ({
    id,
    name,
    cooldown: 10,
    castTimeMs: 0,
    effects: [{ type: 'strike', coefficient: 1 }],
    ...overrides
  });
  const SLASH = 990010;
  const CHOP = 990011;
  const REPLACED = 990012;
  const COSTLY = 990013;
  const profession = defineTestProfession({
    id: 'frenzy',
    name: 'Frenzy',
    catalog: createCanonicalCatalog({
      skills: [
        createWeaponSwapSkill(),
        skill(SLASH, 'Slash', { type: 'Weapon', weapon: 'Sword', slot: 'Weapon_2' }),
        skill(CHOP, 'Chop', { type: 'Weapon', weapon: 'Axe', slot: 'Weapon_2' }),
        skill(REPLACED, 'Replaced', { type: 'Utility', slot: 'Utility' }),
        skill(COSTLY, 'Costly', { type: 'Utility', slot: 'Utility' })
      ]
    }),
    hooks: {
      // After the opening casts, a form hides one utility and a resource delays the other.
      availability: (context, candidate) =>
        context.time < 1
          ? { ready: true }
          : candidate.id === REPLACED
            ? { ready: false, retryAt: null, code: 'test.form', reason: 'Replaced by a form.' }
            : candidate.id === COSTLY
              ? { ready: false, retryAt: 60, code: 'test.resource', reason: 'Waiting for a resource.' }
              : { ready: true }
    }
  });
  const config = {
    primaryWeapon: 'Sword',
    weaponSet2Primary: 'Axe',
    startingWeaponSet: 2,
    sigilSets: [{ names: ['Frenzy'] }, { names: [] }]
  };
  const frenzy = { type: 'buff', buff: 'sigil-of-frenzy' };
  const opening = [cast(CHOP), cast(-3), cast(SLASH), cast(REPLACED), cast(COSTLY), wait(1000)];
  const readyAt = (rotation, runConfig = config) => {
    const result = observeGw2Runtime({ profession: profession.runtimeFor(runConfig), config: runConfig, rotation });
    const cooldowns = observedRuntime(result).cooldownController;
    return { result, ready: (id) => cooldowns.readyAt(id) };
  };

  const base = readyAt(opening);
  const proc = readyAt([...opening, frenzy]);
  assert.deepEqual(proc.result.warnings, []);
  assert.ok(proc.ready(SLASH) < base.ready(SLASH));
  assert.equal(proc.ready(COSTLY), proc.ready(SLASH));
  assert.equal(proc.ready(CHOP), base.ready(CHOP));
  assert.equal(proc.ready(REPLACED), base.ready(REPLACED));

  // A second kill inside the internal cooldown is refused and recharges nothing more.
  const repeated = readyAt([...opening, frenzy, wait(1000), frenzy]);
  assert.equal(repeated.result.warnings.length, 1);
  assert.equal(repeated.ready(SLASH), proc.ready(SLASH));

  // Without Frenzy on the active set, the kill entry is refused.
  const otherSet = readyAt([...opening, frenzy], { ...config, sigilSets: [{ names: [] }, { names: ['Frenzy'] }] });
  assert.equal(otherSet.result.warnings.length, 1);
  assert.equal(otherSet.ready(SLASH), base.ready(SLASH));
});

test('distinct food effects coexist with base food stats, refresh once, and expire independently', () => {
  const config = { attributeInputs: baseAttributeInputs({ power: 2100, ferocity: 70, conditionDamage: 1000 }) };
  const original = structuredClone(config);
  const bun = { type: 'buff', buff: 'dragons-breath-bun', durationMs: 1000 };
  const tofu = { type: 'buff', buff: 'block-of-tofu', durationMs: 3000 };
  const result = observeGw2Runtime({
    profession: fixture.runtimeFor(config),
    config,
    rotation: [
      bun,
      { type: 'combat-start' },
      tofu,
      bun,
      cast(990001),
      wait(2000),
      cast(990001),
      wait(2000),
      cast(990001)
    ]
  });
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(config, original);
  const runtime = observedRuntime(result);
  const query = createGw2CombatQuery({
    profession: fixture.runtimeFor(config),
    config,
    resolvedTimelineEvents: result.events
  });
  const base = createGw2CombatQuery({ profession: fixture.runtimeFor(config), config }).statsAt(0);
  const initial = runtime.query.statsAt(0, null, runtime);
  assert.equal(
    initial.power - base.power,
    FOOD_BUFFS['dragons-breath-bun'].stats.power + FOOD_BUFFS['block-of-tofu'].stats.power
  );
  const partial = query.statsAt(2.1);
  assert.equal(partial.power - base.power, FOOD_BUFFS['block-of-tofu'].stats.power);
  assert.equal(query.statsAt(4.1).power, base.power);
  assert.equal(query.statsAt(4.1).ferocity, base.ferocity);
  assert.equal(runtime.liveEffects.queries.stacks(foodBuffKind('block-of-tofu'), 4.1, 1), 0);
});

test('rotation effect validation rejects unknown effects and invalid durations or charge counts', () => {
  for (const command of [
    { type: 'buff', buff: 'unknown' },
    { type: 'precast', relic: 'Thief' },
    { ...fgs, durationMs: 0 },
    { ...fgs, durationMs: Infinity },
    { type: 'buff', buff: 'sigil-of-frenzy', durationMs: 1000 },
    { type: 'precast', relic: 'Vass', charges: 26 },
    { type: 'precast', relic: 'Claw', charges: 2 }
  ]) {
    assert.ok(validateRotationCommand(command).length);
    assert.throws(() => normalizeRotation([command], null, { strict: true }));
  }

  const rotation = [
    { type: 'precast', relic: 'Vass', charges: 7, durationMs: 1500 },
    fgs,
    { type: 'buff', buff: 'dragons-breath-bun' }
  ];
  assert.deepEqual(normalizeRotation(JSON.parse(JSON.stringify(rotation))), rotation);
});
