/** Exercise the same entry point a build editor imports from the packed workspace. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateAttributes,
  criticalChancePercentFromPrecision,
  specializationLines
} from '@kadenar/gw2-build-calculator';
import { guardianSignets } from '@kadenar/gw2-build-calculator/professions/signets';

test('a weapon swap changes the selected trait bonus without modifying the equipment', () => {
  const build = {
    profession: 'warrior',
    specializations: [{ name: 'Arms', traits: '0-3-0' }],
    equipment: { weapons: ['Sword'], alternateWeapons: ['Axe'] }
  };
  const original = structuredClone(build);
  const sword = calculateAttributes(build);
  const axe = calculateAttributes({ ...build, weaponSet: 2 });
  assert.ok(sword.attributes.conditionDamage > axe.attributes.conditionDamage);
  assert.equal(sword.attributes.conditionDamage, sword.breakdown['Condition Damage'].final);
  assert.deepEqual(build, original);
});

test('a passive drops on recharge unless its retaining trait is selected', () => {
  const id = guardianSignets.BANE_SIGNET.id;
  const build = { profession: 'guardian', equipment: {}, selectedSkillIds: { Utility1: id, Utility2: 999999 } };
  const ready = calculateAttributes(build);
  const cooldown = { skillsOnCooldown: [id] };
  const recharging = calculateAttributes(build, cooldown);
  assert.ok(ready.attributes.power > recharging.attributes.power);
  assert.deepEqual(ready.unmodeledSkillIds, [999999]);
  const retained = { ...build, specializations: [{ name: 'Radiance', traits: '0-0-2' }] };
  const withTrait = calculateAttributes(retained, cooldown);
  assert.equal(withTrait.attributes.power, calculateAttributes(retained).attributes.power);
  assert.ok(withTrait.attributes.power > ready.attributes.power);
});

test('partial equipment does not equip default sigils or exceed the infusion budget', () => {
  const build = {
    profession: 'engineer',
    equipment: {
      infusions: [
        { stat: 'Power', count: 18 },
        { stat: 'Precision', count: 1 }
      ]
    }
  };
  const stats = calculateAttributes(build).attributes;
  const empty = calculateAttributes({ ...build, equipment: {} }).attributes;
  assert.equal(stats.precision, empty.precision);
  assert.ok(stats.power > empty.power);
  assert.equal(stats.criticalChancePercent, criticalChancePercentFromPrecision(stats.precision));
});

test('an editor can reject unknown selections before displaying a total', () => {
  assert.throws(() => specializationLines('unknown'), RangeError);
  assert.throws(
    () => calculateAttributes({ profession: 'warrior', equipment: {}, specializations: [{ name: 'missing' }] }),
    RangeError
  );
  assert.throws(() => calculateAttributes({ profession: 'warrior', equipment: {}, weaponSet: 3 }), RangeError);
});
