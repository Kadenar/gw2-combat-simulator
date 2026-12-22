import assert from 'node:assert/strict';
import test from 'node:test';

import { withPatchPreview } from '#gw2/integrations/patches/authoring/profession.js';
import { applySkillSideEffects } from '#gw2/platform/effects/action-dispatch.js';
import { mesmerCoreHooks } from '#gw2/professions/mesmer/core/hooks.js';
import { completeAxesConfusion, scheduleAxesClones } from '#gw2/professions/mesmer/core/skills/weapons/axe.js';
import { MESMER_SKILL_IDS as ID, MESMER_TRAIT_IDS as TRAIT } from '#gw2/professions/mesmer/data/ids.js';
import { mesmerCatalog, mesmerProfession } from '#gw2/professions/mesmer/profession.js';
import { troubadourHooks } from '#gw2/professions/mesmer/specializations/troubadour/hooks.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';
import { captureEffectEmissions } from '#tests/helpers/effect-emission.js';
import { runMesmer, simulateMesmer } from '#tests/helpers/mesmer-simulation.js';
import { bindTriggerPoints } from '#tests/helpers/trigger-points.js';

// Successful activation rewards are visible at the owning completion transaction.
test('Clarity and blade refunds share their successful completion', () => {
  for (const [id, config, reward] of [
    [
      ID.MIND_THE_GAP,
      { specialization: 'Core', primaryWeapon: 'Spear', secondaryWeapon: '' },
      (event) => event.kind === 'clarity'
    ],
    [
      ID.BLADESONG_HARMONY,
      { specialization: 'Virtuoso', initialResource: 5, selectedTraitIds: [TRAIT.INFINITE_FORGE] },
      (event) => event.type === 'resource' && event.reason === 'Infinite Forge refund'
    ]
  ]) {
    const skill = mesmerCatalog.skillsById.get(id);
    const result = simulateMesmer([{ name: skill.name }], config);
    assert.deepEqual(result.warnings, []);
    const cast = result.events.find((event) => event.type === 'action');
    assert.equal(cast.cancelled, false);
    const applied = result.events.find(reward);
    assert.ok(applied, skill.name);
    assert.equal(applied.at, cast.endsAt, skill.name);
  }
});

// Lute spends its notes when playing begins so its first impact can use the active instrument state.
test('Lute owns its note spend and playing state before its first damage', () => {
  const result = runMesmer([ID.LIVELY_LUTE], { specialization: 'Troubadour', initialResource: 3 });
  assert.deepEqual(result.warnings, []);
  const cast = result.events.find((event) => event.type === 'action');
  assert.equal(cast.cancelled, false);
  const ownedEvents = result.events.filter((event) => event.activationId === cast.activationId);
  const spend = ownedEvents.find((event) => event.type === 'resource' && event.reason === 'profession mechanic');
  const playing = ownedEvents.find((event) => event.type === 'mesmer.instrument');
  const damage = ownedEvents.find((event) => event.type === 'damage');
  assert.ok(spend);
  assert.ok(playing);
  assert.ok(damage);
  assert.equal(spend.at, playing.at);
  assert.ok(ownedEvents.indexOf(spend) < ownedEvents.indexOf(playing));
  assert.ok(playing.at < damage.at);
});

test('Lancer consumes Clarity before preparation and never reuses another activation snapshot', () => {
  const skill = mesmerCatalog.skillsById.get(ID.PHANTASMAL_LANCER);
  const prepared = [];
  const config = { specialization: 'Core', primaryWeapon: 'Spear' };
  const profession = mesmerProfession.runtimeFor(config);
  const runtime = {
    config,
    traits: new Set(),
    time: 0,
    activeWeaponSet: 1,
    profession: profession.createState(config),
    helpers: profession.catalog,
    schedule() {}
  };
  // Bind actual trait selection to the owning lifecycle boundary.
  bindTriggerPoints(runtime, mesmerProfession, config);
  runtime.effects = captureEffectEmissions({
    submit(event) {
      if (event.type === 'mesmer.phantasm-summoned') prepared.push(event.count);

      return event;
    }
  }).effects;
  for (const [id, start, until, cancelled] of [
    ['first', 1, 2, true],
    ['next', 1.1, 0, false],
    ['expiry', 2.04, 2, false]
  ]) {
    runtime.profession.core.clarity = { count: until > 0 ? 1 : 0, expiresAt: until };
    runtime.profession.core.castDetails.set(id, {});
    const cast = { id, skill, start, fullEnd: start + 1, effectiveEnd: start + 1, cancelled, command: {} };
    applySkillSideEffects(runtime, cast, 'castStart', mesmerCoreHooks.sideEffectHandlers);
    assert.equal(runtime.profession.core.castDetails.get(id).clarityConsumed, start < until);
    assert.equal(runtime.profession.core.clarity.count, id === 'expiry' ? 1 : 0);
  }

  assert.deepEqual(prepared, [2, 1, 1]);
});

test('Axe variants retain acceptance snapshots versus live pre-cast clone selection', () => {
  const strikes = [],
    conditions = [];
  const axeClone = (id, createdAt) => ({
    id,
    weapon: 'Axe',
    createdAt,
    attackSequenceIndex: 0,
    actions: { nextActionAt: createdAt, symmetryUntil: 0, ambushUntil: 0 }
  });
  const runtime = {
    time: 2,
    config: { primaryWeapon: 'Axe' },
    activeWeaponSet: 1,
    helpers: mesmerCatalog,
    profession: { core: { clones: [axeClone(1, 0)] } }
  };
  runtime.effects = captureEffectEmissions({
    now: () => runtime.time,
    submit: (event) => {
      (event.type === 'damage' ? strikes : conditions).push(event);
      return event;
    }
  }).effects;
  const cast = {
    id: 'axes',
    skill: mesmerCatalog.skillsById.get(ID.AXES_OF_SYMMETRY),
    start: 1,
    fullEnd: 2,
    effectiveEnd: 2,
    command: {}
  };
  scheduleAxesClones(runtime, cast);
  runtime.profession.core.clones.push(axeClone(2, 1), axeClone(3, 1.1));
  completeAxesConfusion(runtime, { ...cast, skill: mesmerCatalog.skillsById.get(ID.AXES_OF_SYMMETRY_NON_MIRAGE) });
  assert.deepEqual(
    strikes.map((event) => event.metadata.cloneId),
    [1]
  );
  assert.equal(strikes[0].actorType, 'summon');
  assert.equal(conditions.at(-1).stacks, 2);
});

test('Harp start protection is independent of its later playing-state commitment and removable skill action', () => {
  for (const removed of [false, true]) {
    const profession = withPatchPreview(mesmerProfession, {
      id: 'harp-protection',
      label: 'Harp protection',
      professions: {
        mesmer: {
          skills: removed
            ? {
                [ID.HARMONIOUS_HARP]: {
                  sideEffects: { distortion: { removeEffects: [{ type: 'buff', name: 'distortion' }] } }
                }
              }
            : {}
        }
      }
    });
    const result = runMesmer(
      [ID.HARMONIOUS_HARP],
      { patchId: 'harp-protection', specialization: 'Troubadour', selectedTraitIds: [] },
      { profession }
    );
    assert.deepEqual(result.warnings, []);
    const cast = result.events.find((event) => event.type === 'action');
    const playing = result.events.find((event) => event.type === 'mesmer.instrument');
    assert.equal(playing.at, cast.endsAt);
    const protection = result.events.find((event) => event.kind === 'distortion');
    assert.equal(Boolean(protection), !removed);

    if (protection) {
      assert.equal(protection.at, cast.at);
      assert.equal(protection.sourceId, ID.HARMONIOUS_HARP);
      assert.ok(protection.at < playing.at);
    }
  }

  // A canceled start must not reach either emission or instrument state even when manually dispatched.
  applySkillSideEffects(
    {},
    { skill: mesmerCatalog.skillsById.get(ID.HARMONIOUS_HARP), cancelledBeforeCommit: true },
    'castStart',
    troubadourHooks.sideEffectHandlers
  );
});

test('a canceled ambush leaves its window available for the next accepted attempt', () => {
  const result = simulateMesmer(
    ['Dodge / Mirage Cloak', { name: 'Imaginary Axes', interruptMs: 100 }, 'Imaginary Axes'],
    { specialization: 'Mirage', primaryWeapon: 'Axe', secondaryWeapon: '', initialResource: 0 }
  );
  assert.deepEqual(result.warnings, []);
  const attempts = result.events.filter((event) => event.type === 'action' && event.skillId === ID.IMAGINARY_AXES);
  assert.equal(attempts[0].cancelled, true);
  assert.equal(attempts[1].cancelled, false);
  assert.ok(result.events.some((event) => event.type === 'damage' && event.activationId === attempts[1].activationId));
  assert.equal(result.planningState.profession[STATE.AVAILABLE_AMBUSH], null);
});
