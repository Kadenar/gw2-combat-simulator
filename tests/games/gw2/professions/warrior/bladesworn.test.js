import assert from 'node:assert/strict';
import test from 'node:test';

import { withPatchPreview } from '#gw2/integrations/patches/authoring/profession.js';
import { baseAttributeInputs } from '#gw2/platform/attributes/inputs.js';
import { effectStateValue } from '#gw2/platform/combat/effect-state.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';
import { WARRIOR_SKILL_IDS as ID, WARRIOR_TRAIT_IDS as TRAIT } from '#gw2/professions/warrior/data/ids.js';
import { warriorProfession } from '#gw2/professions/warrior/profession.js';
import { wait } from '#tests/helpers/commands.js';
import { observedRuntime, observeGw2Runtime } from '#tests/helpers/observed-runtime.js';
import { assertFlooredDamageMultiplier } from '#tests/helpers/rounded-damage.js';

// Exercise the registered family with one live Core and specialization owner.
function run(rotation, overrides = {}, source = warriorProfession, output = 'detailed') {
  const config = {
    specialization: 'Bladesworn',
    primaryWeapon: 'Axe',
    initialResource: 0,
    selectedTraitIds: [],
    attributeInputs: baseAttributeInputs({ power: 2000, precision: 1000 }),
    target: { armor: 2597 },
    ...overrides
  };
  return observeGw2Runtime({ profession: source.runtimeFor(config), config, rotation, output });
}

const combat = { type: 'combat-start' };
const slash = (charges, extra = {}) => ({ skillId: ID.DRAGON_SLASH_FORCE, releaseAtCharges: charges, ...extra });
const state = (result) => observedRuntime(result).profession.specialization.state;
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

function positiveFlowCount(result, at = result.planningState.atSeconds) {
  const effect = result.planningState.effects.find((entry) => entry.kind === 'positive-flow');
  return effectStateValue(effect, at).count;
}

function positiveFlowDisplay(
  result,
  atSeconds = result.planningState.atSeconds,
  source = withPatchPreview(warriorProfession)
) {
  const items = source.ui.rotationStateSnapshot({
    balanceContext: source.resolvePatch({ id: observedRuntime(result).config.patchId }).balanceContext,
    specialization: 'Bladesworn',
    professionState: result.planningState.profession,
    atSeconds,
    result
  });
  return items.find((item) => item.id === 'positive-flow').value;
}

test('Flow waits for accepted combat and preserves the absolute 40 ms cadence', () => {
  close(state(run([wait(1000), combat])).flow.value, 0);
  close(state(run([wait(39), combat, wait(1)])).flow.value, 0.08);
  close(state(run([wait(40), combat])).flow.value, 0);
  close(state(run([wait(40), combat, wait(40)])).flow.value, 0.08);
  close(state(run([combat, wait(80)])).flow.value, 0.16);
  close(state(run([combat, wait(120)])).flow.value, 0.24);
});

test('precombat control leaves base Flow inactive in execution and presentation until the marker', () => {
  // The control notification is observable during preparation, but cannot start base Flow recovery.
  const result = run(['Kick', wait(1000), combat], { selectedSkillIds: [14502] });
  assert.deepEqual(result.warnings, []);
  assert.equal(
    result.events.some((event) => event.type === 'control' && event.at < result.combatStartTime),
    true
  );
  close(state(result).flow.value, 0);
  for (const [atSeconds, value] of [
    [result.combatStartTime - 0.001, '0 stacks'],
    [result.combatStartTime, '1 stack']
  ]) {
    assert.equal(positiveFlowDisplay(result, atSeconds), value);
  }
});

// The result records missed strikes so targeting edits can replay them. Only an accepted strike starts Flow.
test('an off-target opening strike leaves base Flow inactive in the rotation snapshot', () => {
  for (const offTarget of [true, false]) {
    const result = run([{ name: 'Chop', offTarget }, wait(1000)]);
    assert.deepEqual(result.warnings, []);
    assert.equal(state(result).flow.value > 0, !offTarget);
    assert.equal(positiveFlowCount(result), offTarget ? 0 : 1);
    assert.equal(positiveFlowDisplay(result), offTarget ? '0 stacks' : '1 stack');
  }
});

test('Flow Stabilizer requires preexisting Fury and overlapping windows add independently', () => {
  const config = { selectedSkillIds: [62967] };
  close(state(run(['Flow Stabilizer'], config)).flow.value, 0);
  close(state(run(['Flow Stabilizer'], { ...config, boons: { fury: true } })).flow.value, 15);
  const result = run(['Flow Stabilizer', wait(1000), 'Flow Stabilizer', wait(1000), combat], config);
  assert.deepEqual(result.warnings, []);
  close(state(result).flow.value, 27);
  assert.equal(positiveFlowCount(result), 5);
});

test('Positive Flow works before combat and grants its final tick before its window expires', () => {
  const config = { selectedSkillIds: [62967] };
  for (const duration of [8000, 8040]) {
    const result = run(['Flow Stabilizer', wait(duration), combat], config);
    assert.deepEqual(result.warnings, []);
    close(state(result).flow.value, 32);
    assert.equal(positiveFlowCount(result), duration === 8000 ? 3 : 1);
  }

  const offGrid = run([wait(1), 'Flow Stabilizer', wait(8039), combat], config);
  close(state(offGrid).flow.value, 32);
});

// The trait and both Stabilizer grants contribute on their deadlines. The display shows the next temporary expiry.
test('overlapping Positive Flow grants agree at the trait deadline and after each source expires', () => {
  const config = { selectedSkillIds: [ID.FLOW_STABILIZER], selectedTraitIds: [TRAIT.RIVERS_FLOW] };
  const setup = ['Flow Stabilizer', wait(1000), 'Flow Stabilizer', wait(1000), combat, 'Unsheathe Gunsaber'];
  for (const [delay, stacks, remaining] of [
    [5000, 7, '0.0s'],
    [5040, 5, '1.0s'],
    [6040, 3, '1.0s']
  ]) {
    const result = run([...setup, wait(delay)], config);
    assert.deepEqual(result.warnings, []);
    assert.equal(positiveFlowCount(result), stacks);
    assert.equal(positiveFlowDisplay(result), `${stacks} stacks · ${remaining}`);
  }
});

test('Bladesworn redirects trait and signet grants while ordinary hits produce no Flow', () => {
  const bare = run(['Chop']);
  const trained = run(['Chop'], {
    selectedTraitIds: [TRAIT.AXE_MASTERY],
    attributeInputs: baseAttributeInputs({ power: 2000, precision: 4000 })
  });
  const critical = run(['Chop'], { attributeInputs: baseAttributeInputs({ power: 2000, precision: 4000 }) });
  assert.deepEqual(bare.warnings, []);
  const owner = observedRuntime(bare);
  close(state(bare).flow.value, (Math.floor(owner.time * 25) - Math.floor(owner.firstHitTime * 25)) * 0.08);
  close(state(trained).flow.value - state(critical).flow.value, 2);
  const signet = run([combat, wait(3000)], { selectedSkillIds: [14355] });
  close(state(signet).flow.value, 8);
  assert.equal(signet.planningState.profession[STATE.ADRENALINE].value, 0);
  assert.equal(signet.planningState.profession[STATE.ADRENALINE].maximum, 0);
});

test('Flow caps use the selected profile', () => {
  const patched = withPatchPreview(warriorProfession, {
    id: 'flow-cap',
    label: 'Flow cap',
    professions: {
      warrior: { balanceProfiles: { [TRAIT.GUN_X_SWORD]: { fields: { maximumStacks: { from: 100, to: 7 } } } } }
    }
  });
  const result = run([combat, wait(1000)], { initialResource: 100, patchId: 'flow-cap' }, patched);
  close(state(result).flow.value, 7);
  assert.equal(state(result).flow.maximum, 7);
});

test('removing Positive Flow suppresses regeneration independently of the conditional instant grant', () => {
  const patched = withPatchPreview(warriorProfession, {
    id: 'flow-removed',
    label: 'Positive Flow removed',
    professions: { warrior: { skills: { [ID.FLOW_STABILIZER]: { removeEffects: [{ type: 'buff' }] } } } }
  });
  const result = run(
    ['Flow Stabilizer', wait(1000), combat],
    { patchId: 'flow-removed', selectedSkillIds: [62967], boons: { fury: true } },
    patched
  );
  assert.deepEqual(result.warnings, []);
  close(state(result).flow.value, 15);
  assert.equal(positiveFlowCount(result), 1);
});

test('Gunsaber transitions share recharge, reset chains, and retain the configured weapon set', () => {
  const result = run([
    'Chop',
    'Unsheathe Gunsaber',
    { type: 'cast', skillId: 62966 },
    'Sheathe Gunsaber',
    'Unsheathe Gunsaber'
  ]);
  assert.deepEqual(result.warnings, []);
  const owner = observedRuntime(result);
  const swaps = result.events.filter((event) => event.type === 'sigil_swap');
  assert.equal(swaps.length, 3);
  close(swaps[1].at - swaps[0].at, 4);
  close(swaps[2].at - swaps[1].at, 4);
  assert.equal(owner.activeWeaponSet, 1);
  assert.equal(state(result).gunsaberActive, true);
  // A bar transition resets every declared root, including chains outside the two weapons exercised here.
  assert.deepEqual(
    owner.autoattackController.snapshot(),
    Object.fromEntries(owner.helpers.autoattackChains.map(([root]) => [root, root]))
  );
  assert.equal(
    owner.cooldownController.readyAt(ID.UNSHEATHE_GUNSABER),
    owner.cooldownController.readyAt(ID.SHEATHE_GUNSABER)
  );
});

test('Gunsaber gates standard weapons, ordinary swaps, weapon bursts, and unavailable bundle actions', () => {
  for (const rotation of [
    [62966],
    ['Sheathe Gunsaber'],
    ['Unsheathe Gunsaber', 'Chop'],
    ['Unsheathe Gunsaber', 'Unsheathe Gunsaber'],
    ['__combat_start', 'Swap Weapons'],
    ['Eviscerate'],
    [{ skillId: ID.DRAGON_SLASH_FORCE }]
  ]) {
    const result = run(rotation);
    assert.equal(result.warnings.length, 1, rotation.join(', '));
    assert.ok(!result.warnings[0].message.includes('Unknown skill'));
    assert.equal(observedRuntime(result).activeWeaponSet, 1);
  }
});

test('Sharp as the Wind resolves either action identity before chain checks and records the selected skill', () => {
  for (const sharp of [false, true]) {
    const result = run(
      [
        'Unsheathe Gunsaber',
        { skillId: ID.SWIFT_CUT },
        { skillId: ID.SHARP_STEEL_DIVIDE },
        { skillId: ID.EXPLOSIVE_THRUST }
      ],
      { selectedTraitIds: sharp ? [TRAIT.SHARP_AS_THE_WIND] : [] }
    );
    assert.deepEqual(result.warnings, []);
    const expected = sharp
      ? [ID.SHARP_SWIFT_CUT, ID.SHARP_STEEL_DIVIDE, ID.SHARP_EXPLOSIVE_THRUST]
      : [ID.SWIFT_CUT, ID.STEEL_DIVIDE, ID.EXPLOSIVE_THRUST];
    assert.deepEqual(
      observedRuntime(result)
        .steps.filter((step) => expected.includes(step.skillId))
        .map((step) => step.skillId),
      expected
    );
    assert.equal(observedRuntime(result).autoattackController.read(expected[0]), expected[0]);
  }
});

test('Gunsaber entry traits respect actual combat and explicit precombat does not consume their cooldown', () => {
  for (const trait of [TRAIT.UNSEEN_SWORD, TRAIT.SHARP_AS_THE_WIND, TRAIT.RIVERS_FLOW]) {
    const result = run(['Unsheathe Gunsaber', combat], { selectedTraitIds: [trait] });
    assert.equal(observedRuntime(result).procs.deadline('warrior.bladesworn.gunsaberSwapTrait'), 0);
    assert.equal(positiveFlowCount(result), 1);
  }

  const idle = run(['Unsheathe Gunsaber'], { selectedTraitIds: [TRAIT.UNSEEN_SWORD] });
  assert.equal(idle.totalDamage, 0);
  const active = run([combat, 'Unsheathe Gunsaber', wait(5000)], { selectedTraitIds: [TRAIT.UNSEEN_SWORD] });
  assert.deepEqual(active.warnings, []);
  assert.ok(active.resolvedEvents.some((event) => event.sourceId === TRAIT.UNSEEN_SWORD && event.type === 'damage'));
  close(state(active).flow.value, 30);
  assert.equal(positiveFlowCount(active), 3);
});

test('Unseen Sword defers impact without delaying its entry rewards or extending the observation window', () => {
  // Both entry paths queue the strike independently of the immediate Flow grant and trait cooldown.
  for (const entry of ['Unsheathe Gunsaber', 'Dragon Trigger']) {
    const config = { initialResource: 100, selectedTraitIds: [TRAIT.UNSEEN_SWORD] };
    const before = run([combat, entry, wait(680)], config);
    assert.deepEqual(before.warnings, []);
    assert.equal(
      before.resolvedEvents.some((event) => event.type === 'damage' && event.skillId === 62847),
      false
    );
    close(before.observationEndTime, 0.68);
    assert.equal(positiveFlowCount(before), 3);
    assert.equal(observedRuntime(before).procs.deadline('warrior.bladesworn.gunsaberSwapTrait'), 4);
    const impact = run([combat, entry, wait(720)], config);
    const hits = impact.resolvedEvents.filter((event) => event.type === 'damage' && event.skillId === 62847);
    assert.equal(hits.length, 1);
    close(hits[0].at, 0.72);
    assert.equal(impact.procSteps.find((proc) => proc.skill === 'Unseen Sword').start, 0);
  }
});

test('Unseen Sword evaluates a relic bonus gained between entry and impact', () => {
  // A shadowstep during the pending strike must empower the impact, rather than snapshot entry-time modifiers.
  const rotation = [combat, 'Dragon Trigger', 'Flicker Step', wait(720)];
  const config = { initialResource: 100, selectedTraitIds: [TRAIT.UNSEEN_SWORD] };
  const plain = run(rotation, config);
  const empowered = run(rotation, { ...config, relic: 'Peitha' });
  assert.deepEqual(empowered.warnings, []);
  const damage = (result) => result.resolvedEvents.find((event) => event.type === 'damage' && event.skillId === 62847);
  close(damage(empowered).at, 0.72);
  assertFlooredDamageMultiplier(damage(empowered).damage, damage(plain).damage, 1.1);
});

test('Gunsaber entry grants the selected party boon and resets Martial Cadence without ordinary swap rewards', () => {
  const result = run([combat, 'Unsheathe Gunsaber', wait(1000), 'Sheathe Gunsaber'], {
    allies: { count: 4 },
    selectedTraitIds: [TRAIT.RIVERS_FLOW, TRAIT.MARTIAL_CADENCE, TRAIT.VERSATILE_RAGE, TRAIT.FURIOUS_BURST]
  });
  assert.deepEqual(result.warnings, []);
  const might = result.events.find(
    (event) => event.type === 'buff' && event.sourceId === TRAIT.RIVERS_FLOW && event.kind === 'might'
  );
  assert.equal(might.resolvedAudience.includesSelf, true);
  assert.equal(might.resolvedAudience.alliedPlayerCount, 4);
  close(state(result).flow.value, 24);
  close(observedRuntime(result).procs.deadline('warrior.core.soldierFocus'), 4);
  assert.equal(
    result.events.some((event) => event.sourceId === TRAIT.FURIOUS_BURST),
    false
  );
});

test('removed Gunsaber entry components keep their other effects independent', () => {
  for (const removed of ['strike', 'buff']) {
    const patched = withPatchPreview(warriorProfession, {
      id: `entry-${removed}`,
      label: 'Entry component removal',
      professions: { warrior: { balanceProfiles: { [TRAIT.UNSEEN_SWORD]: { removeEffects: [{ type: removed }] } } } }
    });
    const result = run(
      [combat, 'Unsheathe Gunsaber', wait(1000)],
      { patchId: `entry-${removed}`, selectedTraitIds: [TRAIT.UNSEEN_SWORD] },
      patched
    );
    assert.deepEqual(result.warnings, []);
    close(state(result).flow.value, removed === 'strike' ? 6 : 2);
    assert.equal(result.totalDamage > 0, removed !== 'strike');
    assert.equal(observedRuntime(result).procs.deadline('warrior.bladesworn.gunsaberSwapTrait'), 4);
  }
});

test('Gunsaber entry cooldown is exclusive and a later accepted entry refreshes the existing Flow window', () => {
  const patched = withPatchPreview(warriorProfession, {
    id: 'instant-gunsaber',
    label: 'Instant Gunsaber recharge',
    professions: {
      warrior: {
        skills: {
          [ID.UNSHEATHE_GUNSABER]: { fields: { cooldown: { from: 5, to: 0 } } },
          [ID.SHEATHE_GUNSABER]: { fields: { cooldown: { from: 5, to: 0 } } }
        }
      }
    }
  });
  const config = { patchId: 'instant-gunsaber', selectedTraitIds: [TRAIT.UNSEEN_SWORD] };
  const rotation = [combat, 'Unsheathe Gunsaber', wait(4000), 'Sheathe Gunsaber', 'Unsheathe Gunsaber'];
  const boundary = run(rotation, config, patched);
  assert.deepEqual(boundary.warnings, []);
  assert.equal(positiveFlowCount(boundary, 5.04), 1);
  const later = run([...rotation, wait(40), 'Sheathe Gunsaber', 'Unsheathe Gunsaber'], config, patched);
  assert.deepEqual(later.warnings, []);
  assert.match(positiveFlowDisplay(later, 1, patched), /^3 stacks/);
  assert.equal(positiveFlowCount(later), 3);
  assert.equal(positiveFlowCount(later, 9.04), 3);
  assert.equal(positiveFlowCount(later, 9.08), 1);
});

test('Dragon Trigger spends entry Flow once and owns actual charge ticks without starting recharge', () => {
  const result = run(['Dragon Trigger', wait(480), combat], { initialResource: 25 });
  assert.deepEqual(result.warnings, []);
  assert.equal(state(result).gunsaberActive, true);
  assert.equal(state(result).dragonTriggerActive, true);
  assert.equal(state(result).dragonCharges.value, 2);
  close(state(result).flow.value, 5);
  close(state(result).dragonTriggerFlowSpent, 5);
  assert.equal(observedRuntime(result).cooldownController.hasCooldown(ID.DRAGON_TRIGGER), false);
  const ticks = result.events.filter((event) => event.reason === 'dragon trigger charge');
  assert.deepEqual(
    ticks.map((event) => [event.at, event.flowSpent]),
    [
      [0.24, 0],
      [0.48, 5]
    ]
  );
  assert.equal(
    observedRuntime(result).cooldownController.readyAt(ID.UNSHEATHE_GUNSABER),
    observedRuntime(result).cooldownController.readyAt(ID.SHEATHE_GUNSABER)
  );
  const insufficient = run(['Dragon Trigger'], { initialResource: 14 });
  assert.ok(insufficient.warnings[0].message.includes('15 flow'));
  assert.equal(state(insufficient).gunsaberActive, false);
  assert.equal(state(insufficient).flow.value, 14);
});

test('a stalled charge waits for actual Positive Flow and a slash releases at the first affordable tick', () => {
  const result = run(['Dragon Trigger', wait(480), 'Flow Stabilizer', slash(2), combat], {
    initialResource: 15,
    selectedSkillIds: [62967]
  });
  assert.deepEqual(result.warnings, []);
  const release = result.events.find(
    (event) => event.reason === 'profession mechanic' && event.resource === 'dragon charges'
  );
  close(release.at, 1.92);
  close(release.flowSpent, 5);
  assert.equal(release.chargesReached, 2);
  assert.ok(result.events.some((event) => event.reason === 'dragon trigger charge' && event.flowSpent === 0));
  assert.equal(state(result).dragonTriggerActive, false);
  assert.ok(observedRuntime(result).cooldownController.readyAt(ID.DRAGON_TRIGGER) > release.at);
});

test('Dragon Trigger admits its exact deadline then expires autonomously and stale ticks cannot revive it', () => {
  const patched = withPatchPreview(warriorProfession, {
    id: 'short-trigger',
    label: 'Short charge deadline',
    professions: { warrior: { skills: { [ID.DRAGON_TRIGGER]: { fields: { duration: { from: 30, to: 0.48 } } } } } }
  });
  const config = { patchId: 'short-trigger', initialResource: 20 };
  const released = run(['Dragon Trigger', slash(2), combat], config, patched);
  assert.deepEqual(released.warnings, []);
  close(released.events.find((event) => event.reason === 'profession mechanic').at, 0.48);
  const expired = run(['Dragon Trigger', wait(481), combat], config, patched);
  assert.equal(state(expired).dragonTriggerActive, false);
  assert.equal(state(expired).dragonCharges.value, 0);
  assert.equal(state(expired).nextDragonChargeAt, 0);
  assert.equal(observedRuntime(expired).cooldownController.rechargeFor(ID.DRAGON_TRIGGER).workAnchorAt, 0.48);
  const stalled = run(['Dragon Trigger', slash(3), combat], config, patched);
  assert.ok(stalled.warnings.some(({ message: warning }) => warning.includes('reached 2')));
});

// Accepting a cast-bar skill closes charging and rejects later slashes even if that cast is canceled.
test('cast-bar skills exit charging at acceptance, while instant skills retain the active charge window', () => {
  const instant = run(['Dragon Trigger', 'Flow Stabilizer', wait(480), combat], {
    initialResource: 30,
    selectedSkillIds: [62967]
  });
  assert.deepEqual(instant.warnings, []);
  assert.equal(state(instant).dragonTriggerActive, true);
  assert.equal(state(instant).dragonCharges.value, 2);
  const exited = run(
    ['Dragon Trigger', wait(240), { name: 'Combat Stimulant', interruptAfterMs: 1 }, wait(500), slash(1), combat],
    { initialResource: 30, selectedSkillIds: [62978] }
  );
  const rejectedSlash = exited.steps.find((step) => step.skillId === ID.DRAGON_SLASH_FORCE);
  assert.equal(rejectedSlash.invalid, true);
  assert.match(rejectedSlash.invalidReason, /Enter Dragon Trigger/);
  assert.equal(exited.warnings.length, 1);
  assert.match(exited.warnings[0].message, /Enter Dragon Trigger/);
  assert.equal(state(exited).gunsaberActive, true);
  assert.equal(state(exited).dragonTriggerActive, false);
  close(state(exited).flow.value, 15);
  assert.equal(exited.events.filter((event) => event.reason === 'dragon trigger charge').length, 1);
  close(observedRuntime(exited).cooldownController.rechargeFor(ID.DRAGON_TRIGGER).workAnchorAt, 0.24);
});

test('Dragon Slash captures its tier and refunds only charge Flow after successful completion', () => {
  const config = { initialResource: 100, selectedTraitIds: [TRAIT.BURST_MASTERY, TRAIT.BERSERKERS_POWER] };
  const result = run([combat, 'Dragon Trigger', slash(10)], config);
  assert.deepEqual(result.warnings, []);
  const hit = result.resolvedEvents.find((event) => event.type === 'damage' && event.skillId === ID.DRAGON_SLASH_FORCE);
  assert.equal(hit.metadata.warriorAdrenalineSpent, 30);
  assert.equal(hit.metadata.warriorBurstTier, 3);
  const power = result.events.filter((event) => event.type === 'buff' && event.sourceId === TRAIT.BERSERKERS_POWER);
  assert.equal(power.length, 1);
  assert.equal(power[0].stacks, 4);
  assert.ok(power[0].at > hit.at);
  const bare = run([combat, 'Dragon Trigger', slash(10)], { initialResource: 100 });
  close(state(result).flow.value - state(bare).flow.value, 9);
  const canceled = run([combat, 'Dragon Trigger', slash(2, { interruptAfterMs: 1 })], config);
  assert.deepEqual(canceled.warnings, []);
  assert.equal(canceled.totalDamage, 0);
  assert.equal(state(canceled).dragonTriggerActive, false);
  assert.equal(
    canceled.events.some(
      (event) => event.sourceId === TRAIT.BURST_MASTERY || event.sourceId === TRAIT.BERSERKERS_POWER
    ),
    false
  );
  close(state(canceled).flow.value, 100 - 15 - 5 + canceled.planningState.atSeconds * 2);
});

test('Daring Dragon changes actual charge cost/cap and completion boons while Sharp Slash keeps condition ownership', () => {
  const result = run([combat, 'Dragon Trigger', slash(10)], {
    initialResource: 100,
    selectedTraitIds: [TRAIT.DARING_DRAGON, TRAIT.SHARP_AS_THE_WIND, TRAIT.DRAGONSCALE_DEFENSE],
    allies: { count: 4 }
  });
  assert.deepEqual(result.warnings, []);
  const release = result.events.find((event) => event.reason === 'profession mechanic');
  assert.equal(release.chargesReached, 5);
  assert.equal(release.flowSpent, 40);
  const slashHit = result.resolvedEvents.find(
    (event) => event.type === 'damage' && event.skillId === ID.SHARP_DRAGON_SLASH_FORCE
  );
  assert.equal(slashHit.metadata.warriorAdrenalineSpent, 20);
  const burning = result.events.filter(
    (event) => event.type === 'condition' && event.skillId === ID.SHARP_DRAGON_SLASH_FORCE
  );
  assert.ok(burning.length > 0);
  assert.ok(burning.every((event) => event.actorType === 'player'));
  const alacrity = result.events.find((event) => event.type === 'buff' && event.sourceId === TRAIT.DARING_DRAGON);
  assert.equal(alacrity.resolvedAudience.alliedPlayerCount, 4);
  assert.equal(alacrity.duration, 10);
  assert.ok(result.events.some((event) => event.type === 'buff' && event.sourceId === TRAIT.DRAGONSCALE_DEFENSE));
  for (const offTarget of [false, true]) {
    const controlled = run([combat, 'Dragon Trigger', slash(1, { offTarget })], {
      initialResource: 100,
      selectedTraitIds: [TRAIT.UNYIELDING_DRAGON]
    });
    assert.deepEqual(controlled.warnings, []);
    assert.equal(
      controlled.events.some(
        (event) => event.type === 'control' && !event.offTarget && event.sourceId === TRAIT.UNYIELDING_DRAGON
      ),
      !offTarget
    );
  }
});

// Reload changes charge yield, while Daring Dragon still spends Flow once per paid conversion interval.
test('Daring Dragon with Tactical Reload caps charges and preserves entry and conversion costs', () => {
  const result = run(['Tactical Reload', 'Dragon Trigger', slash(10), combat], {
    initialResource: 100,
    selectedTraitIds: [TRAIT.DARING_DRAGON],
    selectedSkillIds: [ID.TACTICAL_RELOAD]
  });
  assert.deepEqual(result.warnings, []);
  const entry = result.events.find((event) => event.reason === 'dragon trigger entry');
  const release = result.events.find((event) => event.reason === 'profession mechanic');
  assert.equal(entry.amount, -15);
  assert.equal(entry.maximumCharges, 5);
  assert.equal(release.chargesReached, 5);
  assert.equal(release.flowSpent, 20);
  close(state(result).flow.value, 65);
  assert.equal(state(result).dragonTriggerActive, false);
});

// Keep the assumed endpoint adjustable through the trait's balance profile.
test('Daring Dragon Force endpoint responds to balance patches', () => {
  const patched = withPatchPreview(warriorProfession, {
    id: 'daring-force',
    label: 'Daring Force endpoint',
    professions: {
      warrior: { balanceProfiles: { [TRAIT.DARING_DRAGON]: { fields: { coefficientMultiplier: 0.75 } } } }
    }
  });
  const result = run(
    [combat, 'Dragon Trigger', slash(5)],
    { initialResource: 100, selectedTraitIds: [TRAIT.DARING_DRAGON], patchId: 'daring-force' },
    patched
  );
  assert.deepEqual(result.warnings, []);
  const ordinary = run([combat, 'Dragon Trigger', slash(5)], {
    initialResource: 100,
    selectedTraitIds: [TRAIT.DARING_DRAGON]
  });
  const release = result.events.find((event) => event.reason === 'profession mechanic');
  const hit = (run) => run.resolvedEvents.find((event) => event.type === 'damage');
  assert.equal(hit(result).coefficient, release.coefficient);
  assert.ok(hit(result).coefficient > hit(ordinary).coefficient);
});

test('Tactical Reload restores existing ammunition and doubles charges only for the next Dragon Trigger entry', () => {
  const result = run(['Flow Stabilizer', 'Tactical Reload', 'Dragon Trigger', slash(10), combat], {
    initialResource: 100,
    selectedSkillIds: [62967, 62901]
  });
  assert.deepEqual(result.warnings, []);
  const ammo = observedRuntime(result).cooldownController.readAmmo(ID.FLOW_STABILIZER);
  assert.equal(ammo.charges, ammo.maximum);
  assert.equal(state(result).tacticalReloadUntil, 0);
  const ticks = result.events.filter((event) => event.reason === 'dragon trigger charge');
  assert.deepEqual(
    ticks.map((event) => event.value),
    [2, 4, 6, 8, 10]
  );
  assert.equal(result.events.find((event) => event.reason === 'profession mechanic').flowSpent, 20);
});

// Reloading a full magazine clears old progress; a partial refill keeps the earliest missing charge.
test('Tactical Reload clears full Cartridges recharge and restores the longest timer when depleted', () => {
  const cartridges = 'Overcharged Cartridges';
  const reload = 'Tactical Reload';
  const config = { selectedSkillIds: [ID.OVERCHARGED_CARTRIDGES, ID.TACTICAL_RELOAD] };
  const initial = run([cartridges], config);
  const firstDeadline = observedRuntime(initial).cooldownController.readAmmo(ID.OVERCHARGED_CARTRIDGES).nextRechargeAt;

  const full = run([cartridges, wait(4000), reload], config);
  const fullAmmo = observedRuntime(full).cooldownController.readAmmo(ID.OVERCHARGED_CARTRIDGES);
  assert.deepEqual(full.warnings, []);
  assert.equal(fullAmmo.charges, 2);
  assert.equal(fullAmmo.nextRechargeAt, null);
  assert.deepEqual(fullAmmo.recharges, []);

  const spentAgain = run([cartridges, wait(4000), reload, wait(4000), cartridges], config);
  const newAmmo = observedRuntime(spentAgain).cooldownController.readAmmo(ID.OVERCHARGED_CARTRIDGES);
  assert.deepEqual(spentAgain.warnings, []);
  assert.equal(newAmmo.recharges.length, 1);
  // The new magazine owns fresh recharge work after the full refill removed its previous queue.
  close(newAmmo.nextRechargeAt, newAmmo.recharges[0].workAnchorAt + 16);
  assert.ok(newAmmo.nextRechargeAt > firstDeadline);

  const partial = run([cartridges, cartridges, wait(4000), reload], config);
  const partialAmmo = observedRuntime(partial).cooldownController.readAmmo(ID.OVERCHARGED_CARTRIDGES);
  assert.deepEqual(partial.warnings, []);
  assert.equal(partialAmmo.charges, 1);
  assert.equal(partialAmmo.recharges.length, 1);
  close(partialAmmo.nextRechargeAt, firstDeadline);
});

// Spending a magazine reserves recharge work for every consumed round in the sequential queue.
test('Artillery Slash queues recharge for all rounds spent together', () => {
  const result = run(['Unsheathe Gunsaber', { type: 'cast', skillId: 62732 }]);
  const ammo = observedRuntime(result).cooldownController.readAmmo(ID.ARTILLERY_SLASH);
  assert.deepEqual(result.warnings, []);
  assert.equal(ammo.charges, 0);
  assert.equal(ammo.recharges.length, ammo.maximum);
  assert.ok(ammo.recharges.every((progress) => progress.workAnchorAt === ammo.recharges[0].workAnchorAt));
});

test('Dragonspike resets exit recharge and an old expiry cannot close a replacement charge window', () => {
  const result = run(['Dragon Trigger', slash(1), 'Dragonspike Mine', 'Dragon Trigger', wait(28500), combat], {
    initialResource: 100,
    selectedSkillIds: [62960]
  });
  assert.deepEqual(result.warnings, []);
  assert.equal(state(result).dragonTriggerActive, true);
  assert.equal(state(result).dragonCharges.value, 10);
  const entries = result.events.filter((event) => event.reason === 'dragon trigger entry');
  assert.equal(entries.length, 2);
  assert.equal(state(result).dragonTriggerEventActivationId, entries[1].activationId);
  assert.ok(observedRuntime(result).time > entries[0].deadline);
  assert.ok(observedRuntime(result).time < entries[1].deadline);
  assert.equal(observedRuntime(result).cooldownController.hasCooldown(ID.DRAGON_TRIGGER), false);
});

test('Tactical Reload can be consumed through its deadline and expires afterward', () => {
  for (const [delay, expected] of [
    [9960, 2],
    [10000, 2],
    [10001, 1]
  ]) {
    const result = run(['Tactical Reload', wait(delay), 'Dragon Trigger', wait(240), combat], {
      initialResource: 100,
      selectedSkillIds: [62901]
    });
    assert.deepEqual(result.warnings, []);
    assert.equal(state(result).dragonCharges.value, expected);

    if (expected === 2) assert.equal(state(result).tacticalReloadUntil, 0);
    else assert.ok(state(result).tacticalReloadUntil <= observedRuntime(result).time);
  }
});

test('Artillery Slash spends captured rounds once and successful ammunition traits use the same count', () => {
  for (const sharp of [false, true]) {
    const result = run(['Unsheathe Gunsaber', { type: 'cast', skillId: 62732 }], {
      selectedTraitIds: [TRAIT.FIERCE_AS_FIRE, ...(sharp ? [TRAIT.SHARP_AS_THE_WIND] : [])]
    });
    assert.deepEqual(result.warnings, []);
    const id = sharp ? ID.SHARP_ARTILLERY_SLASH : ID.ARTILLERY_SLASH;
    assert.equal(observedRuntime(result).cooldownController.readAmmo(id).charges, 0);
    const grant = result.events.find((event) => event.type === 'buff' && event.sourceId === TRAIT.FIERCE_AS_FIRE);
    assert.equal(grant.stacks, 2);
    assert.equal(
      result.events.find((event) => event.type === 'control' && event.skillId === id).controlKind,
      sharp ? 'stun' : 'daze'
    );
  }

  const canceled = run(['Unsheathe Gunsaber', { skillId: 62732, interruptAfterMs: 1 }], {
    selectedTraitIds: [TRAIT.FIERCE_AS_FIRE]
  });
  assert.deepEqual(canceled.warnings, []);
  const magazine = observedRuntime(canceled).cooldownController.readAmmo(ID.ARTILLERY_SLASH);
  assert.equal(magazine.charges, magazine.maximum);
  assert.equal(canceled.totalDamage, 0);
  assert.equal(
    canceled.events.some((event) => event.sourceId === TRAIT.FIERCE_AS_FIRE),
    false
  );
  const roar = run(["Dragon's Roar"], { secondaryWeapon: 'Pistol', selectedTraitIds: [TRAIT.FIERCE_AS_FIRE] });
  assert.deepEqual(roar.warnings, []);
  assert.equal(
    roar.events.find((event) => event.type === 'buff' && event.sourceId === TRAIT.FIERCE_AS_FIRE).stacks,
    observedRuntime(roar).cooldownController.readAmmo(ID.DRAGONS_ROAR).maximum
  );
});

test('Lush Forest reduces current-bar recharge only and preserves the normal Artillery exclusion', () => {
  for (const gunsaber of [false, true]) {
    const rotation = ['Cyclone Axe', ...(gunsaber ? ['Unsheathe Gunsaber'] : []), 'Flow Stabilizer'];
    // Invoked signets recharge independently of the equipped skill bar.
    const config = {
      selectedSkillIds: [62967],
      selectedTraitIds: [TRAIT.SIGNET_MASTERY],
      target: { armor: 2597, health: 1000000, fixedHealthFraction: 0.4 }
    };
    const bare = run(rotation, config);
    const trained = run(rotation, { ...config, selectedTraitIds: [...config.selectedTraitIds, TRAIT.LUSH_FOREST] });
    const signetReadyAt = observedRuntime(bare).cooldownController.readyAt(ID.LESSER_SIGNET_OF_MIGHT);
    assert.ok(signetReadyAt > 0);
    assert.equal(observedRuntime(trained).cooldownController.readyAt(ID.LESSER_SIGNET_OF_MIGHT), signetReadyAt);
    const mastery = trained.events.find((event) => event.kind === 'signet-mastery');
    assert.equal(mastery.skillId, ID.LESSER_SIGNET_OF_MIGHT);
    assert.equal(mastery.name, 'Lesser Signet of Might');
    assert.ok(trained.procSteps.some((proc) => proc.detail === '10 might; Signet Mastery stack'));
    assert.deepEqual(trained.warnings, []);
    close(
      observedRuntime(bare).cooldownController.readyAt(ID.CYCLONE_AXE) -
        observedRuntime(trained).cooldownController.readyAt(ID.CYCLONE_AXE),
      gunsaber ? 0 : 0.6
    );
  }

  const excluded = run(['Unsheathe Gunsaber', { type: 'cast', skillId: 62732 }], {
    selectedTraitIds: [TRAIT.LUSH_FOREST]
  });
  assert.equal(
    excluded.procSteps.some((proc) => proc.skill === 'Lush Forest'),
    false
  );
});

test('cartridges activate on the queue, upgrade once, and expire without another action', () => {
  const config = { selectedSkillIds: [68085] };
  const once = run(['Overcharged Cartridges'], config);
  assert.deepEqual(once.warnings, []);
  const first = state(once).overchargedCartridgeWindows[0];
  assert.equal(first.supercharged, false);
  assert.ok(first.startedAt > 0);
  assert.ok(first.startedAt < once.rotationEndTime);
  const twice = run(['Overcharged Cartridges', 'Overcharged Cartridges'], config);
  const upgraded = state(twice).overchargedCartridgeWindows.at(-1);
  assert.equal(upgraded.supercharged, true);
  const thrice = run(
    ['Overcharged Cartridges', 'Overcharged Cartridges', { type: 'cooldown-reset' }, 'Overcharged Cartridges'],
    config
  );
  assert.equal(state(thrice).overchargedCartridgeWindows.at(-1).expiresAt, upgraded.expiresAt);
  const expired = run(['Overcharged Cartridges', wait(9000)], config);
  assert.deepEqual(expired.planningState.profession[STATE.OVERCHARGED_CARTRIDGE_WINDOWS], []);
  const canceled = run([{ name: 'Overcharged Cartridges', interruptAfterMs: 1 }, wait(1000)], config);
  assert.deepEqual(state(canceled).overchargedCartridgeWindows, []);
});

test('only accepted explosions apply cartridge Burning and extend Guns and Glory after the triggering damage', () => {
  const config = { selectedSkillIds: [68085], selectedTraitIds: [TRAIT.GUNS_AND_GLORY] };
  const result = run(['Overcharged Cartridges', 'Unsheathe Gunsaber', { type: 'cast', skillId: 62732 }], config);
  assert.deepEqual(result.warnings, []);
  assert.ok(state(result).gunsAndGloryUntil > observedRuntime(result).time);
  const burning = result.events.find(
    (event) => event.type === 'condition' && event.sourceId === ID.OVERCHARGED_CARTRIDGES
  );
  assert.equal(burning.ownerActorType, 'player');
  assert.equal(burning.actorType, 'effect');
  const bare = run(['Overcharged Cartridges', 'Unsheathe Gunsaber', { type: 'cast', skillId: 62732 }], {
    selectedSkillIds: [68085]
  });
  close(
    result.resolvedEvents.find((event) => event.type === 'damage').damage,
    bare.resolvedEvents.find((event) => event.type === 'damage').damage
  );
  const missed = run(['Overcharged Cartridges', 'Unsheathe Gunsaber', { skillId: 62732, offTarget: true }], config);
  assert.equal(state(missed).gunsAndGloryUntil, 0);
  assert.equal(
    missed.events.some((event) => event.type === 'condition' && event.sourceId === ID.OVERCHARGED_CARTRIDGES),
    false
  );
  const expired = run(['Unsheathe Gunsaber', { type: 'cast', skillId: 62732 }, wait(13000)], config);
  assert.ok(state(expired).gunsAndGloryUntil <= observedRuntime(expired).time);
});

test('cartridge component removal separates its bonus and Burning and a removed upgrade preserves the old occurrence', () => {
  for (const removed of ['condition', 'buff']) {
    const patched = withPatchPreview(warriorProfession, {
      id: `cartridge-${removed}`,
      label: 'Cartridge removal',
      professions: {
        warrior: {
          skills: {
            [ID.OVERCHARGED_CARTRIDGES]: {
              sideEffects: { cartridges: { removeEffects: [{ type: removed, all: true }] } }
            }
          }
        }
      }
    });
    const config = { patchId: `cartridge-${removed}`, selectedSkillIds: [68085] };
    const result = run(
      ['Overcharged Cartridges', 'Unsheathe Gunsaber', { type: 'cast', skillId: 62732 }],
      config,
      patched
    );
    assert.deepEqual(result.warnings, []);
    assert.equal(state(result).overchargedCartridgeWindows.length > 0, removed === 'condition');
    assert.equal(
      result.events.some((event) => event.type === 'condition' && event.sourceId === ID.OVERCHARGED_CARTRIDGES),
      false
    );
    const bare = run([wait(600), 'Unsheathe Gunsaber', { type: 'cast', skillId: 62732 }]);
    const damage = (value) =>
      value.resolvedEvents.find((event) => event.type === 'damage' && event.skillId === ID.ARTILLERY_SLASH).damage;
    assert.ok(Math.abs(damage(result) - damage(bare) * (removed === 'condition' ? 1.15 : 1)) <= 1);
  }

  const patched = withPatchPreview(warriorProfession, {
    id: 'upgrade-removed',
    label: 'Upgrade removed',
    professions: {
      warrior: {
        skills: {
          [ID.OVERCHARGED_CARTRIDGES]: {
            sideEffects: { cartridges: { removeEffects: [{ type: 'buff', name: 'supercharged-cartridges' }] } }
          }
        }
      }
    }
  });
  const result = run(
    ['Overcharged Cartridges', 'Overcharged Cartridges', 'Unsheathe Gunsaber', { type: 'cast', skillId: 62732 }],
    { patchId: 'upgrade-removed', selectedSkillIds: [68085] },
    patched
  );
  assert.deepEqual(result.warnings, []);
  assert.equal(state(result).overchargedCartridgeWindows.length, 1);
  assert.equal(state(result).overchargedCartridgeWindows[0].supercharged, false);
  assert.equal(
    result.events.some((event) => event.type === 'condition' && event.sourceId === ID.OVERCHARGED_CARTRIDGES),
    true
  );
});

// Release choices are observed via the same lazy presentation interface used by the editor.
test('release choices use native charge outcomes and disable unreachable levels without future Flow assumptions', () => {
  const config = { initialResource: 25, selectedTraitIds: [TRAIT.DARING_DRAGON] };
  const skill = warriorProfession.catalog.skillsById.get(ID.DRAGON_SLASH_FORCE);
  const model = warriorProfession.ui
    .castEditor({ specialization: 'Bladesworn' }, skill)
    .prepare({
      preview: (command) => run(['Dragon Trigger', ...(command ? [command] : [])], config),
      formatTime: (ms) => `${(ms / 1000).toFixed(3)}s`
    });
  assert.deepEqual(
    model.choices.map((choice) => choice.id),
    ['maximum', '1', '2', '3', '4', '5']
  );
  assert.match(model.choices[1].label, /10.00 Flow/);
  assert.match(model.choices[2].label, /0.00 Flow/);
  assert.equal(model.choices[3].disabled, true);
  assert.ok(model.choices[3].reason.includes('reached 2'));
  assert.equal(model.apply('3', 0), null);
});

test('release choices honor observed regeneration, trait variants, and already reached charge levels', () => {
  const skill = warriorProfession.catalog.skillsById.get(ID.DRAGON_SLASH_FORCE);
  const editor = warriorProfession.ui.castEditor({ specialization: 'Bladesworn' }, skill);
  const formatTime = (ms) => `${(ms / 1000).toFixed(3)}s`;
  const model = editor.prepare({
    formatTime,
    preview: (command) =>
      run(['Dragon Trigger', wait(480), 'Flow Stabilizer', ...(command ? [command] : [])], {
        initialResource: 15,
        selectedSkillIds: [62967],
        selectedTraitIds: [TRAIT.SHARP_AS_THE_WIND]
      })
  });
  assert.equal(model.choices[2].disabled, false);
  assert.match(model.choices[2].label, /3.00 coefficient/);
  const held = editor.prepare({
    formatTime,
    preview: (command) => run(['Dragon Trigger', wait(2400), ...(command ? [command] : [])], { initialResource: 100 })
  });
  assert.deepEqual(
    held.choices.map((choice) => choice.id),
    ['maximum', '10']
  );
  const closed = editor.prepare({
    formatTime,
    preview: () => run(['Dragon Trigger', 'Combat Stimulant'], { initialResource: 100, selectedSkillIds: [62978] })
  });
  assert.deepEqual(
    closed.choices.map((choice) => choice.id),
    ['maximum']
  );
  assert.match(closed.unavailableMessage, /Enter Dragon Trigger/);
});

// Selected Positive Flow counts survive independently until each window expires, in resources and observations.
test('Flow Stabilizer uses authored stacks for regeneration and both observations', () => {
  const source = withPatchPreview(warriorProfession, {
    id: 'flow-count',
    label: 'Flow count',
    professions: {
      warrior: {
        skills: { [ID.FLOW_STABILIZER]: { effects: [{ type: 'buff', name: 'Positive Flow', stacks: 3, duration: 1 }] } }
      }
    }
  });
  const config = { patchId: 'flow-count', selectedSkillIds: [ID.FLOW_STABILIZER] };
  const result = run(['Flow Stabilizer', wait(400), 'Flow Stabilizer', wait(800)], config, source);
  assert.deepEqual(result.warnings, []);
  close(state(result).flow.value, 25.8);
  assert.equal(positiveFlowCount(result), 3);
  assert.match(positiveFlowDisplay(result, 1.2, source), /^3 stacks/);
  const expired = run(['Flow Stabilizer', wait(400), 'Flow Stabilizer', wait(1000)], config, source);
  close(state(expired).flow.value, 27);
  assert.equal(positiveFlowCount(expired), 3);
  assert.equal(positiveFlowCount(expired, observedRuntime(expired).time + 0.04), 0);
});

// Ammunition spent multiplies the selected trait grant rather than replacing it.
test('Fierce as Fire scales its authored grant by committed ammunition', () => {
  const source = withPatchPreview(warriorProfession, {
    id: 'fierce-count',
    label: 'Fierce count',
    professions: {
      warrior: {
        balanceProfiles: { [TRAIT.FIERCE_AS_FIRE]: { effects: [{ type: 'buff', name: 'fierce-as-fire', stacks: 3 }] } }
      }
    }
  });
  const result = run(
    ['Unsheathe Gunsaber', { type: 'cast', skillId: 62732 }],
    { patchId: 'fierce-count', selectedTraitIds: [TRAIT.FIERCE_AS_FIRE] },
    source
  );
  assert.deepEqual(result.warnings, []);
  assert.equal(
    result.events.find((event) => event.type === 'buff' && event.sourceId === TRAIT.FIERCE_AS_FIRE).stacks,
    6
  );
});
