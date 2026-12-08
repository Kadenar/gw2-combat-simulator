import assert from 'node:assert/strict';
import test from 'node:test';

import { normalizeRotation } from '#gw2/platform/builds/rotation.js';
import { WARRIOR_SKILL_IDS as ID } from '#gw2/professions/warrior/data/ids.js';
import { warriorProfession } from '#gw2/professions/warrior/profession.js';
import { observedRuntime, observeGw2Runtime, planningFixture } from '#tests/helpers/observed-runtime.js';

test('weapon bursts require their equipped weapon set before spending adrenaline', () => {
  // An alternate weapon remains unavailable until its set becomes active.
  const config = { specialization: 'Core', initialResource: 30, primaryWeapon: 'Hammer' };
  const profession = warriorProfession.runtimeFor(config);
  const equipped = { ...config, weaponSet2Primary: 'Spear' };
  const result = observeGw2Runtime({
    profession,
    config: equipped,
    rotation: [{ type: 'cast', skillId: ID.HARRIERS_TOSS }, 'Swap Weapons', { type: 'cast', skillId: ID.HARRIERS_TOSS }]
  });
  const bursts = result.steps.filter((step) => step.skillId === ID.HARRIERS_TOSS);
  assert.equal(bursts.length, 2);
  assert.equal(bursts[0].invalid, true);
  assert.equal(Boolean(bursts[1].invalid), false);
  assert.equal(result.warnings.length, 1);
  assert.ok(observedRuntime(result).profession.core.adrenaline.value < config.initialResource);
});

test('burst log aliases use the canonical input and cooldown', () => {
  const config = { specialization: 'Core', initialResource: 30, primaryWeapon: 'Spear' };
  const profession = warriorProfession.runtimeFor(config);
  const result = observeGw2Runtime({
    profession,
    config,
    rotation: normalizeRotation([73006])
  });
  assert.deepEqual(result.warnings, []);
  assert.equal(result.steps[0].skillId, ID.HARRIERS_TOSS);
  assert.ok(result.planningState.cooldownsBySkillId[ID.HARRIERS_TOSS].remainingMs > 0);
  assert.equal(result.planningState.cooldownsBySkillId[73006], undefined);
});

test('spear burst damage selects the accepted adrenaline tier and respects the Spellbreaker cap', () => {
  // Vary the resource reservation, not the recorded log ID or an independently selectable tier.
  const damage = (specialization, initialResource) => {
    const config = { specialization, initialResource, primaryWeapon: 'Spear' };
    const result = observeGw2Runtime({
      profession: warriorProfession.runtimeFor(config),
      config,
      rotation: [ID.HARRIERS_TOSS]
    });
    assert.deepEqual(result.warnings, []);
    return result.totalDamage;
  };

  const tiers = [10, 20, 30].map((resource) => damage('Core', resource));
  assert.ok(tiers[0] > 0 && tiers[1] > tiers[0] && tiers[2] > tiers[1]);
  assert.equal(damage('Spellbreaker', 10), damage('Spellbreaker', 20));
});

test('Berserker admits ordinary bursts outside Berserk and primal bursts inside it', () => {
  const config = { specialization: 'Berserker', initialResource: 30, primaryWeapon: 'Axe' };
  const opener = observeGw2Runtime({
    profession: warriorProfession.runtimeFor(config),
    config,
    rotation: [ID.EVISCERATE]
  });
  assert.deepEqual(opener.warnings, []);
  for (const active of [false, true]) {
    const state = planningFixture(warriorProfession, config, (runtime) => {
      runtime.profession.specialization.state.berserkUntil = active ? Infinity : null;
    });
    assert.equal(state.availability[ID.EVISCERATE].ready, !active);
    assert.equal(state.availability[ID.DECAPITATE].ready, active);
  }
});

test('Adrenaline Rush grants adrenaline without damage or on-hit resource gains', () => {
  // The utility grant must remain independent of target contact and respect the adrenaline cap.
  for (const [initialResource, expected] of [
    [0, 3],
    [29, 30]
  ]) {
    const config = { specialization: 'Core', initialResource, primaryWeapon: 'Sword', secondaryWeapon: 'Sword' };
    const result = observeGw2Runtime({
      profession: warriorProfession.runtimeFor(config),
      config,
      rotation: ['Riposte', 'Adrenaline Rush']
    });
    assert.deepEqual(result.warnings, []);
    assert.equal(observedRuntime(result).profession.core.adrenaline.value, expected);
    assert.equal(
      result.resolvedEvents.some((event) => event.type === 'damage'),
      false
    );
  }
});

test('an unaffordable burst cannot partially spend the live adrenaline pool', () => {
  // Acceptance owns spending: insufficient resources reject the command without changing its pool.
  const config = { specialization: 'Core', initialResource: 6, primaryWeapon: 'Axe' };
  const result = observeGw2Runtime({
    profession: warriorProfession.runtimeFor(config),
    config,
    rotation: ['Eviscerate']
  });
  assert.equal(result.steps[0].invalid, true);
  assert.match(result.warnings[0].message, /requires 10 adrenaline/);
  const core = observedRuntime(result).profession.core;
  assert.equal(core.adrenaline.value, 6);
  assert.equal(Object.hasOwn(core, 'resource'), false);
});
