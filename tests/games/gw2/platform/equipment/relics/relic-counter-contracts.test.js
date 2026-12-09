import assert from 'node:assert/strict';
import test from 'node:test';

import { blightbringer } from '#gw2/platform/equipment/relics/rules/blightbringer.js';
import { visionary } from '#gw2/platform/equipment/relics/rules/visionary.js';
import { captureEffectEmissions } from '#tests/helpers/effect-emission.js';

// Pulses share a buildup cooldown, while sibling stacks and the relic's own payload cannot advance the counter.
test('Blightbringer counts later poison pulses and resets before reward reactions', () => {
  const state = blightbringer.createState();
  const observations = [];
  const ctx = {
    effects: captureEffectEmissions({
      submit(event) {
        observations.push([state.count, state.readyAt]);
        blightbringer.condition(ctx, state, event, { conditionStackIndex: 1 });
        return event;
      }
    }).effects
  };
  const apply = (at, activationId, overrides = {}, conditionStackIndex = 1) =>
    blightbringer.condition(
      ctx,
      state,
      {
        type: 'condition',
        condition: 'Poisoned',
        stacks: 10,
        at,
        activationId,
        actorType: 'player',
        ...overrides
      },
      { conditionStackIndex }
    );
  apply(0, 'excluded', { actorType: 'summon' });
  assert.equal(state.count, 0);
  apply(0, 'first');
  apply(0, 'first');
  apply(0, 'first', {}, 2);
  assert.equal(state.count, 1);
  apply(0.24, 'first');
  assert.equal(state.count, 1, 'Buildup stays blocked through its cooldown boundary');
  for (const at of [0.28, 0.56, 0.84, 1.12]) apply(at, 'first');
  assert.equal(state.count, 5, 'Later pulses of one cast can arm the relic');
  apply(1.12, 'first', { name: 'Bonus poison' });
  assert.equal(state.count, 5, 'A bonus stack from the same skill application cannot release the payload');
  apply(1.16, 'next');
  assert.equal(state.count, 0);
  const readyAt = state.readyAt;
  assert.ok(observations.length > 0, 'The armed application emits the relic payload');
  assert.ok(observations.every(([count, deadline]) => count === 0 && deadline === readyAt));
  for (let i = 0; i < 8; i++) apply(6, `blocked-${i}`);
  assert.equal(state.count, 0);
  apply(readyAt, 'boundary');
  assert.equal(state.count, 0);
  apply(readyAt + 0.04, 'blocked-0');
  assert.equal(state.count, 1);
  assert.ok(readyAt > 1.16, 'The payload blocks buildup until its own cooldown ends');
});

// Buildup consumption must be visible before the new damage window, and historical queries retain the old window.
test('Visionary publishes its consumed counter before its reward and resumes buildup after expiry', () => {
  const state = visionary.createState();
  state.stacks = 7;
  const observations = [];
  const ctx = {
    effects: captureEffectEmissions({
      announce(request) {
        observations.push([request.announcement.name, state.stacks, state.windows.length]);
      }
    }).effects
  };
  const combo = { at: 1, actorType: 'player', finisherType: 'Blast' };
  visionary.combo(ctx, state, combo);
  assert.deepEqual(observations, [
    ['Relic of the Visionary', 0, 0],
    ["Vloxx's Vision", 0, 1]
  ]);
  const until = state.windows[0].until;
  visionary.combo(ctx, state, { ...combo, at: until });
  assert.equal(state.stacks, 0);
  visionary.combo(ctx, state, { ...combo, at: until + 0.000001 });
  assert.equal(state.stacks, 1);
  assert.equal(visionary.outgoingDamageBonus(ctx, state, 2), 0.1);
  assert.equal(visionary.outgoingDamageBonus(ctx, state, until + 1), 0);
});
