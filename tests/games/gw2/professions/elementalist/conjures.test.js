import assert from 'node:assert/strict';
import test from 'node:test';

import { calculateAttributePreview } from '#gw2/app/build/attribute-preview-calculation.js';
import { withPatchPreview } from '#gw2/integrations/patches/authoring/profession.js';
import { evaluateSkillDamage } from '#gw2/platform/skill-damage/measure-occurrences.js';
import { elementalistCatalog } from '#gw2/professions/elementalist/catalog.js';
import { isConjuredWeapon } from '#gw2/professions/elementalist/core/mechanics/conjures.js';
import { elementalistCoreModule } from '#gw2/professions/elementalist/core/module.js';
import { createElementalistCoreState } from '#gw2/professions/elementalist/core/state.js';
import { ELEMENTALIST_SKILL_IDS as ID } from '#gw2/professions/elementalist/data/ids.js';
import { elementalistProfession } from '#gw2/professions/elementalist/profession.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';
import { evaluateAttributeDeclarations } from '#tests/helpers/attribute-declarations.js';
import { createNativeApp, runNative } from '#tests/helpers/elementalist-simulation.js';
import { planningFixture } from '#tests/helpers/observed-runtime.js';

// Replacing a patch catalog changes which damage events borrow equipped weapon strength.
test('conjured weapon lookup stays scoped to its skill catalog', () => {
  const base = { skills: [{ conjureWeapon: 'Fixture bundle' }] };
  const patched = { skills: [{}] };
  assert.equal(isConjuredWeapon(base, 'Fixture bundle'), true);
  assert.equal(isConjuredWeapon(patched, 'Fixture bundle'), false);
  assert.equal(isConjuredWeapon(base, 'Fixture bundle'), true);
});

const hammerOptions = {
  lines: [['Fire'], ['Air'], ['Arcane']],
  weapons: ['Sword', 'Dagger'],
  selectedSkillIds: { Utility1: 5624 },
  assumptions: { quickness: false, alacrity: false }
};

// The attribute selector equips the sampled player independently of their saved build.
test('selecting and clearing a conjure updates the detached attribute preview', () => {
  const { app } = createNativeApp(hammerOptions);
  const build = structuredClone(app.build);
  const baseline = calculateAttributePreview(app).attributes;
  const held = calculateAttributePreview(app, { conjure: 'Lightning Hammer' }).attributes;
  assert.ok(held.Precision.final > baseline.Precision.final);
  assert.ok(held.Ferocity.final > baseline.Ferocity.final);
  assert.deepEqual(calculateAttributePreview(app, { conjure: 'None' }).attributes, baseline);
  assert.deepEqual(app.build, build);
});

// Only the bundle attack assumes a fresh copy. Its delayed hit reads the selected lifetime.
test('isolated bundle attacks lose held bonuses when the conjure expires before impact', () => {
  const profession = withPatchPreview(elementalistProfession, {
    id: 'short-conjure',
    label: 'Short conjure',
    professions: { elementalist: { skills: { [ID.CONJURE_LIGHTNING_HAMMER]: { fields: { duration: 0.04 } } } } }
  });
  const occurrences = [ID.LIGHTNING_LEAP, ID.ARCANE_WAVE].map((id) => ({
    id: String(id),
    name: elementalistCatalog.skillsById.get(id).name,
    effect: { kind: 'skill', id },
    source: 'Skill',
    unit: 'activation',
    icon: ''
  }));
  const criticalDamage = (patchId) => {
    const config = {
      patchId,
      specialization: 'Core',
      primaryWeapon: 'Sword',
      selectedSkillIds: [ID.CONJURE_LIGHTNING_HAMMER, ID.ARCANE_WAVE]
    };
    return evaluateSkillDamage({ config, occurrences }, profession).occurrences.map((row) => {
      assert.equal(row.status, 'measured', row.reason);
      return row.measurement.strikeComponents[0].breakdown.criticalDamageMultiplier;
    });
  };

  const [heldLeap, utility] = criticalDamage('current');
  const [expiredLeap] = criticalDamage('short-conjure');
  assert.ok(heldLeap > expiredLeap);
  assert.equal(expiredLeap, utility);
});

test('Lightning Hammer keeps normal weapon skills visible but unavailable across specializations', () => {
  for (const specialization of ['Core', 'Tempest', 'Weaver', 'Catalyst', 'Evoker']) {
    for (const conjureEquipped of [null, 'Lightning Hammer']) {
      const state = planningFixture(
        elementalistProfession,
        { specialization, startAttunement: 'Fire', secondaryAttunement: 'Fire' },
        (runtime) => {
          runtime.profession.core.conjureEquipped = conjureEquipped;
        }
      );
      assert.equal(state.availability[elementalistCatalog.skillsById.get(45313).id].ready, !conjureEquipped);
      assert.equal(state.availability[elementalistCatalog.skillsById.get(5726).id].ready, Boolean(conjureEquipped));
      assert.equal(state.availability[elementalistCatalog.skillsById.get(5720).id].ready, false);
      const groups = elementalistProfession.ui.paletteGroups({
        catalog: elementalistCatalog,
        specialization,
        professionState: state.profession,
        build: { selectedSkillIds: { Utility1: 5624, Utility2: 5567 } }
      });
      assert.equal(groups.filter(({ id }) => id.startsWith('elementalist-conjure-weapon-')).length, 2);
    }
  }
});

test('conjures expire their equipped and ground copies and restore the normal weapon bar', () => {
  // All conjures share the lifetime contract; waiting cannot preserve an equipped bundle indefinitely.
  for (const weapon of ['Lightning Hammer', 'Frost Bow', 'Fiery Greatsword']) {
    const conjure = `Conjure ${weapon}`;
    const result = runNative({
      ...hammerOptions,
      selectedSkillIds: {
        [weapon === 'Fiery Greatsword' ? 'Elite' : 'Utility1']: elementalistCatalog.skills.find(
          (candidate) => candidate.name === conjure
        ).id
      },
      rotation: [conjure, 30000, 'Flame Uprising']
    });
    assert.deepEqual(result.warnings, [], weapon);
    assert.equal(result.planningState.profession[STATE.CONJURE_EQUIPPED], null, weapon);
    assert.equal(result.planningState.profession[STATE.CONJURE_EXPIRES_AT], 0, weapon);
    assert.deepEqual(result.planningState.profession[STATE.CONJURE_PICKUPS], {}, weapon);
  }
});

test('ground pickup preserves cooldowns and accepts a late start only before expiry', () => {
  const result = runNative({
    ...hammerOptions,
    rotation: [
      'Conjure Lightning Hammer',
      'Lightning Leap',
      '__drop_bundle',
      '__pickup_Lightning Hammer',
      'Lightning Leap'
    ]
  });
  assert.deepEqual(result.warnings, []);
  assert.equal(result.planningState.profession[STATE.CONJURE_EQUIPPED], 'Lightning Hammer');
  assert.deepEqual(result.planningState.profession[STATE.CONJURE_PICKUPS], {});
  const leaps = result.steps.filter((step) => step.skillName === 'Lightning Leap');
  assert.equal(leaps[1].start - leaps[0].end, 6400);

  // The pickup starts while the ground copy exists and finishes after the original lifetime ends.
  const late = runNative({
    ...hammerOptions,
    rotation: ['Conjure Lightning Hammer', 29900, '__pickup_Lightning Hammer', 1000, 'Lightning Swing']
  });
  assert.deepEqual(late.warnings, []);
  assert.equal(late.planningState.profession[STATE.CONJURE_EQUIPPED], 'Lightning Hammer');

  const expired = runNative({
    ...hammerOptions,
    rotation: ['Conjure Lightning Hammer', 30000, '__pickup_Lightning Hammer', 'Lightning Swing']
  });
  assert.ok(expired.warnings.some(({ message: warning }) => /pickup is unavailable or expired/.test(warning)));
  assert.ok(expired.warnings.some(({ message: warning }) => /requires the Lightning Hammer bundle/.test(warning)));
});

test('picking up the second conjure after twenty-nine seconds starts a fresh thirty-second window', () => {
  // The ground copy supplies a new player duration instead of inheriting the original hammer's remaining second.
  for (const elapsedMs of [29900, 30000]) {
    const result = runNative({
      ...hammerOptions,
      rotation: ['Conjure Lightning Hammer', 29000, '__pickup_Lightning Hammer', elapsedMs]
    });
    assert.deepEqual(result.warnings, []);
    const pickup = result.steps.find((step) => step.skillName === '__pickup_Lightning Hammer');
    const grant = result.events.find(
      (event) => event.type === 'elementalist.conjure' && event.skillName === '__pickup_Lightning Hammer'
    );
    assert.equal(grant.conjureExpiresAt, pickup.end / 1000 + 30);
    assert.equal(
      result.planningState.profession[STATE.CONJURE_EQUIPPED],
      elapsedMs < 30000 ? 'Lightning Hammer' : null
    );
  }
});

test('Lightning Hammer advances its autoattack chain and resets it when dropped', () => {
  const result = runNative({
    ...hammerOptions,
    rotation: [
      'Conjure Lightning Hammer',
      'Lightning Swing',
      'Static Swing',
      'Thunderclap',
      'Lightning Swing',
      '__drop_bundle',
      '__pickup_Lightning Hammer',
      'Lightning Swing'
    ]
  });
  assert.deepEqual(result.warnings, []);
  const denied = runNative({ ...hammerOptions, rotation: ['Conjure Lightning Hammer', 'Static Swing'] });
  assert.ok(denied.warnings.some(({ message: warning }) => /Lightning Swing/.test(warning)));
});

test('Lightning Hammer attributes follow the wielder through utility hits, drop, and expiry', () => {
  const core = createElementalistCoreState();
  const runtime = { profession: { core } };
  const attributes = { precision: 1000, ferocity: 0 };
  const context = { runtime, config: { selectedTraitIds: [] }, event: { skillName: 'Arcane Wave' }, time: 1 };
  const baseline = evaluateAttributeDeclarations(context, attributes, elementalistCoreModule.attributes);
  // Attribute queries read the live equipped bundle and its expiry.
  Object.assign(core, { conjureEquipped: 'Lightning Hammer', conjureExpiresAt: 31 });
  const held = evaluateAttributeDeclarations(
    { catalog: elementalistCatalog, ...context },
    attributes,
    elementalistCoreModule.attributes
  );
  assert.ok(held.precision > baseline.precision);
  assert.ok(held.ferocity > baseline.ferocity);
  assert.deepEqual(
    evaluateAttributeDeclarations({ ...context, time: 31 }, attributes, elementalistCoreModule.attributes),
    baseline
  );
  Object.assign(core, { conjureEquipped: null, conjureExpiresAt: 0 });
  assert.deepEqual(evaluateAttributeDeclarations(context, attributes, elementalistCoreModule.attributes), baseline);
});
