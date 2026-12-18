import assert from 'node:assert/strict';
import test from 'node:test';

import { planningBuffAt } from '#gw2/platform/results/result-queries.js';
import { WARRIOR_TRAIT_IDS as TRAIT } from '#gw2/professions/warrior/data/ids.js';
import { warriorProfession } from '#gw2/professions/warrior/profession.js';
import { createObservedProfessionSimulator, observedRuntime } from '#tests/helpers/observed-runtime.js';

const simulate = createObservedProfessionSimulator(warriorProfession, {
  specialization: 'Berserker',
  primaryWeapon: 'Axe',
  initialResource: 30,
  selectedTraitIds: [TRAIT.MARCHING_ORDERS, TRAIT.MARTIAL_CADENCE],
  target: { armor: 2597 }
});

// Use the accepted observation so the timer agrees with actual Stability consumption.
function stabilityItem(result) {
  assert.deepEqual(result.warnings, []);
  return warriorProfession.ui
    .rotationStateSnapshot({
      balanceContext: { catalog: warriorProfession.catalog },
      specialization: 'Berserker',
      build: { specializations: [{ name: 'Tactics', traits: '0-0-1' }] },
      professionState: result.planningState.profession,
      atSeconds: result.planningState.atSeconds,
      planningState: result.planningState
    })
    .find((item) => item.id === 'warrior-stability');
}

test('Head Butt consumes Martial Cadence Stability, blocks its self-stun, and clears the timer', () => {
  const prefix = ['Berserk', 'Decapitate'];
  assert.ok(stabilityItem(simulate(undefined, prefix)));
  const consumed = simulate(undefined, [...prefix, 'Head Butt']);
  assert.equal(stabilityItem(consumed), undefined);
  assert.equal(planningBuffAt(consumed.planningState, 'stability'), null);
  assert.equal(observedRuntime(consumed).cursor.selfStunUntil, 0);

  const cancelled = simulate(undefined, [...prefix, { name: 'Head Butt', interruptMs: 100 }]);
  assert.ok(stabilityItem(cancelled));
  assert.equal(observedRuntime(cancelled).cursor.selfStunUntil, 0);
});

for (const [name, trait] of [
  ['Stalwart Strength', TRAIT.STALWART_STRENGTH],
  ['Brave Stride', TRAIT.BRAVE_STRIDE]
]) {
  test(`Head Butt consumes Stability from ${name} to block its own self-stun`, () => {
    const result = simulate(undefined, ['Head Butt'], { selectedTraitIds: [trait] });
    assert.deepEqual(result.warnings, []);
    assert.ok(result.resolvedEvents.some((event) => event.sourceId === trait && event.kind === 'stability'));
    assert.equal(observedRuntime(result).cursor.selfStunUntil, 0);
    assert.equal(planningBuffAt(result.planningState, 'stability'), null);
  });
}

test('Head Butt self-stuns without Stability and leaves configured permanent Stability available', () => {
  const unprotected = simulate(undefined, ['Head Butt']);
  assert.deepEqual(unprotected.warnings, []);
  assert.ok(observedRuntime(unprotected).cursor.selfStunUntil > unprotected.planningState.atSeconds);
  const permanent = simulate(undefined, ['Head Butt'], { boons: { stability: true } });
  assert.deepEqual(permanent.warnings, []);
  assert.equal(observedRuntime(permanent).cursor.selfStunUntil, 0);
});
