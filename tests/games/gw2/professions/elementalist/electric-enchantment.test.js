import assert from 'node:assert/strict';
import test from 'node:test';

import { applyBalanceProfilePatch, applySkillPatch } from '#gw2/integrations/patches/authoring/patches.js';
import { createProcRegistry } from '#gw2/platform/combat/procs/registry.js';
import { damageOccurrences } from '#gw2/platform/skill-damage/list-occurrences.js';
import { elementalistStrikeRequest } from '#gw2/professions/elementalist/core/events.js';
import {
  ELEMENTALIST_SKILL_IDS as ID,
  ELEMENTALIST_TRAIT_IDS as TRAIT
} from '#gw2/professions/elementalist/data/ids.js';
import { elementalistProfession } from '#gw2/professions/elementalist/profession.js';
import { evokerHooks } from '#gw2/professions/elementalist/specializations/evoker/hooks.js';
import {
  consumeElectricEnchantment,
  grantElectricEnchantments
} from '#gw2/professions/elementalist/specializations/evoker/mechanics/electric-enchantment.js';
import { familiarAttackCompleted } from '#gw2/professions/elementalist/specializations/evoker/mechanics/trigger-points.js';
import { evokerState } from '#gw2/professions/elementalist/specializations/evoker/state.js';
import { activeBatches } from '#kernel/resources/batch-list.js';
import { withSkill } from '#tests/helpers/catalog-overrides.js';
import { captureEffectEmissions } from '#tests/helpers/effect-emission.js';
import { runElementalist } from '#tests/helpers/elementalist-simulation.js';
import { observedRuntime } from '#tests/helpers/observed-runtime.js';
import { bindTriggerPoints } from '#tests/helpers/trigger-points.js';

const config = { specialization: 'Evoker', selectedTraitIds: [] };
const native = elementalistProfession.runtimeFor(config);

/**
 * Capture real packet expansion while isolating the charge owner and selected balance catalog.
 * Trait selection belongs to the fixture because a build's traits never change during a run.
 */
function fixture(catalog = native.catalog, traits = []) {
  const state = evokerState.create();
  const capture = captureEffectEmissions();
  let activation = 0;
  return {
    ...capture,
    state,
    context: {
      time: 2,
      helpers: catalog,
      procs: createProcRegistry(() => ({ helpers: catalog })),
      traits: new Set(traits),
      profession: { specialization: { kind: 'Evoker', state } },
      effects: capture.effects,
      combat: { allocateEffectActivation: () => `enchantment:${activation++}` }
    }
  };
}

test('Electric Enchantment preserves charges during its shared cooldown and ignores empty attempts', () => {
  const { context, state, events } = fixture();
  const skill = { id: ID.FIRE_STRIKE, name: 'Fixture strike' };
  const hit = (at) => consumeElectricEnchantment(context, { type: 'damage', at, skillId: skill.id });
  hit(0.5);
  grantElectricEnchantments(context, { at: 1, stacks: 2, duration: 6, skill });
  hit(1);
  assert.equal(state.electricEnchantmentGrants[0].count, 1);
  const before = events.length;
  for (const at of [1, 1.5, 1.96, 2]) hit(at);
  assert.equal(events.length, before);
  assert.equal(state.electricEnchantmentGrants[0].count, 1);
  assert.equal(state.electricEnchantmentGrants[0].expiresAt, 7);
  hit(2.04);
  assert.equal(state.electricEnchantmentGrants.length, 0);
  assert.ok(events.length > before);
});

test('new grants neither reset the enchantment cooldown nor extend older charge lifetimes', () => {
  const { context, state } = fixture();
  const skill = { id: ID.FIRE_STRIKE, name: 'Fixture strike' };
  grantElectricEnchantments(context, { at: 1, stacks: 2, duration: 6, skill });
  consumeElectricEnchantment(context, { type: 'damage', at: 1 });
  grantElectricEnchantments(context, { at: 1.2, stacks: 1, duration: 0.4, skill });
  consumeElectricEnchantment(context, { type: 'damage', at: 1.4 });
  assert.deepEqual(
    state.electricEnchantmentGrants.map((grant) => grant.count),
    [1, 1]
  );
  consumeElectricEnchantment(context, { type: 'damage', at: 2.04 });
  assert.equal(activeBatches(state.electricEnchantmentGrants, 2.04, { order: 'insertion' }).length, 0);
});

test('successive familiar commands retain their independent deferred charge grants', () => {
  // Synthetic delays verify that a later command cannot discard an earlier command's pending charges.
  for (const replacementAt of [0.5, 2, 2.5]) {
    const result = runElementalist(
      [
        { type: 'cast', skillId: ID.ZAP },
        { type: 'wait', durationMs: replacementAt * 1000 },
        { type: 'cast', skillId: ID.ZAP },
        { type: 'wait', durationMs: 3000 }
      ],
      {
        specialization: 'Evoker',
        evokerElement: 'Air',
        initialEvokerCharges: 6,
        selectedTraitIds: [TRAIT.GALVANIC_ENCHANTMENT]
      },
      {
        catalog: (catalog) =>
          withSkill(catalog, ID.ZAP, {
            effects: [],
            sideEffects: catalog.skillsById
              .get(ID.ZAP)
              .sideEffects.map((rule) =>
                rule.do.type === 'elementalist.evoker.complete-familiar'
                  ? { ...rule, do: { ...rule.do, amount: 2 } }
                  : rule
              )
          }),
        timeline: [
          { at: replacementAt - 0.1, run: (runtime) => runtime.resourceController.replace('familiarCharges', 6) }
        ]
      }
    );
    assert.deepEqual(result.warnings, []);
    const grants = result.events.filter(
      (event) => event.name === 'Electric Enchantment' && event.detail?.startsWith('+')
    );
    assert.equal(grants.length, 2);
    assert.ok(grants.every((grant) => grant.at >= 2));
    assert.equal(evokerState.from(observedRuntime(result).profession).electricEnchantmentGrants.length, grants.length);
  }
});

test('familiar completion grants charges before a strike at the same timestamp', () => {
  const result = runElementalist(
    [
      { type: 'cast', skillId: ID.ZAP },
      { type: 'wait', durationMs: 3000 }
    ],
    {
      specialization: 'Evoker',
      evokerElement: 'Air',
      initialEvokerCharges: 6,
      selectedTraitIds: [TRAIT.GALVANIC_ENCHANTMENT]
    },
    {
      catalog: (catalog) =>
        withSkill(catalog, ID.ZAP, {
          effects: [],
          sideEffects: catalog.skillsById
            .get(ID.ZAP)
            .sideEffects.map((rule) =>
              rule.do.type === 'elementalist.evoker.complete-familiar'
                ? { ...rule, do: { ...rule.do, amount: 2 } }
                : rule
            )
        }),
      initialize(runtime) {
        runtime.effects.emit(
          elementalistStrikeRequest(runtime, {
            at: 2,
            sourceId: 42,
            skillId: 42,
            skillName: 'Fixture strike',
            actorType: 'player',
            coefficient: 1,
            skillWeapon: 'Unequipped'
          })
        );
      }
    }
  );
  assert.deepEqual(result.warnings, []);
  assert.equal(
    result.resolvedEvents.filter((event) => event.type === 'damage' && event.name === 'Electric Enchantment').length,
    1
  );
});

test('Lightning Blitz grants its intrinsic and selected trait charges only after familiar completion', () => {
  for (const selected of [false, true]) {
    let pending = false;
    const result = runElementalist(
      [
        { type: 'cast', skillId: ID.LIGHTNING_BLITZ },
        { type: 'wait', durationMs: 4000 }
      ],
      {
        specialization: 'Evoker',
        evokerElement: 'Air',
        initialEvokerEmpowered: 3,
        selectedTraitIds: selected ? [TRAIT.GALVANIC_ENCHANTMENT] : []
      },
      {
        catalog: (catalog) =>
          withSkill(catalog, ID.LIGHTNING_BLITZ, {
            // A hit qualifies the intrinsic charge before the synthetic completion deadline.
            effects: [{ type: 'strike', coefficient: 1, atMs: 0 }],
            sideEffects: catalog.skillsById
              .get(ID.LIGHTNING_BLITZ)
              .sideEffects.map((rule) =>
                rule.do.type === 'elementalist.evoker.complete-familiar'
                  ? { ...rule, do: { ...rule.do, amount: 2 } }
                  : rule
              )
          }),
        timeline: [
          {
            at: 1,
            run(runtime) {
              pending = true;
              assert.deepEqual(evokerState.from(runtime.profession).electricEnchantmentGrants, []);
            }
          }
        ]
      }
    );
    assert.deepEqual(result.warnings, []);
    assert.equal(pending, true);
    const grants = evokerState.from(observedRuntime(result).profession).electricEnchantmentGrants;
    assert.equal(grants.length, selected ? 2 : 1);
    assert.ok(grants.every((grant) => grant.at === 2));
    assert.equal(grants[0].traitId, undefined);

    if (selected) assert.equal(grants[1].traitId, TRAIT.GALVANIC_ENCHANTMENT);
  }
});

test('Lightning Blitz only arms the next strike if the hare hits, directly or through Procession', () => {
  // Repeated hits on one foe earn a single charge. The hare cannot spend it during its own attack.
  for (const skillId of [ID.LIGHTNING_BLITZ, ID.ELEMENTAL_PROCESSION]) {
    for (const offTarget of [false, true]) {
      const result = runElementalist(
        [
          { type: 'cast', skillId, ...(offTarget ? { offTarget } : { impactDelayMs: 1600 }) },
          { type: 'wait', durationMs: 5600 },
          { type: 'cast', skillId: ID.ARCANE_WAVE },
          { type: 'wait', durationMs: 2000 }
        ],
        {
          ...config,
          evokerElement: 'Air',
          initialEvokerEmpowered: 3,
          selectedSkillIds: [ID.ELEMENTAL_PROCESSION, ID.ARCANE_WAVE]
        }
      );
      assert.deepEqual(result.warnings, []);
      const arcs = result.resolvedEvents.filter(
        (event) => event.type === 'damage' && event.sourceId === 'elementalist.electric-enchantment'
      );
      assert.deepEqual(
        arcs.map((event) => event.skillId),
        offTarget ? [] : [ID.ARCANE_WAVE]
      );
      assert.deepEqual(evokerState.from(observedRuntime(result).profession).electricEnchantmentGrants, []);
    }
  }
});

test('skill and trait providers share grant announcements while retaining patched lifetimes and attribution', () => {
  const catalog = applySkillPatch(
    applyBalanceProfilePatch(native.catalog, {
      balanceProfiles: { [TRAIT.GALVANIC_ENCHANTMENT]: { fields: { playerStacks: 4, duration: 6 } } }
    }),
    {
      skills: {
        [ID.HARES_AGILITY]: {
          sideEffects: {
            'electric-enchantment': { effects: [{ type: 'buff', name: 'Hare Enchantment', stacks: 2, duration: 9 }] }
          }
        }
      }
    }
  );
  // The build selects Galvanic Enchantment throughout; the skill providers grant independently of it.
  const { context, state, announcements, events: emittedEvents } = fixture(catalog, [TRAIT.GALVANIC_ENCHANTMENT]);
  const providers = [
    [ID.HARES_AGILITY, 'elementalist.evoker.hares-agility', 2, 11, 'skill'],
    [ID.IGNITE, null, 4, 8, 'trait']
  ];
  for (const [id, task] of providers) {
    const skill = catalog.skillsById.get(id);
    const cast = { id: `grant:${id}`, effectiveEnd: 2, skill };

    if (task) evokerHooks.tasks[task](context, { cast });
    else {
      bindTriggerPoints(context, elementalistProfession, { specialization: 'Evoker' });
      context.fireTrigger(familiarAttackCompleted, { cast });
    }
  }

  assert.deepEqual(
    state.electricEnchantmentGrants.map(({ count: charges, expiresAt }) => [charges, expiresAt]),
    [
      [4, 8],
      [2, 11]
    ]
  );
  const preview = damageOccurrences({ ...native, catalog }, config).find(
    (entry) => entry.id === 'profession:electric-enchantment'
  );
  assert.ok(preview.icon);
  for (const [index, [id, , stacks, , procType]] of providers.entries()) {
    const announcement = announcements[index].announcement;
    assert.equal(announcement.name, preview.name);
    assert.equal(announcement.icon, preview.icon);
    assert.equal(announcements[index].attribution.sourceId, id);
    assert.equal(announcement.sourceSkill, catalog.skillsById.get(id).name);
    assert.equal(announcement.type, procType);
    assert.equal(announcement.detail, `+${stacks} ${stacks === 1 ? 'stack' : 'stacks'}`);
  }

  // Newest grants win without transferring trait ownership or refreshing a sibling batch.
  for (const [at, expectedTrait, remaining] of [
    [2, TRAIT.GALVANIC_ENCHANTMENT, 5],
    [5, TRAIT.GALVANIC_ENCHANTMENT, 4],
    [8.000001, undefined, 1],
    [11.000001, undefined, 0]
  ]) {
    context.time = at;
    const before = emittedEvents.length;
    consumeElectricEnchantment(context, {
      type: 'damage',
      at,
      actorType: 'player',
      sourceId: ID.ZAP,
      skillId: ID.ZAP,
      skillName: 'Zap'
    });
    assert.equal(
      activeBatches(state.electricEnchantmentGrants, context.time, { order: 'earliest-expiry' }).reduce(
        (sum, grant) => sum + grant.count,
        0
      ),
      remaining
    );
    const packets = emittedEvents.slice(before);
    assert.equal(packets.length > 0, at < 11);
    assert.ok(packets.every((event) => event.traitId === expectedTrait));
  }
});

// Earlier-expiring future grants must not intercept a spend, and removal must retain the selected attribution.
test('Electric Enchantment skips pending batches and removes spent grants without losing their identity', () => {
  const { context, state, events } = fixture();
  const skill = { id: ID.FIRE_STRIKE, name: 'Triggering skill' };
  grantElectricEnchantments(context, { at: 2, stacks: 1, duration: 8, skill, traitId: TRAIT.GALVANIC_ENCHANTMENT });
  const pending = state.electricEnchantmentGrants[0];
  grantElectricEnchantments(context, { at: 1, stacks: 1, duration: 10, skill });
  const available = state.electricEnchantmentGrants.find((grant) => grant !== pending);
  const hit = { type: 'damage', at: 1, actorType: 'player', skillId: skill.id, skillName: skill.name };
  consumeElectricEnchantment(context, hit);
  assert.equal(available.count, 0);
  assert.equal(pending.count, 1);
  assert.deepEqual(state.electricEnchantmentGrants, [pending]);
  assert.equal(state.electricEnchantmentGrants[0], pending);
  assert.ok(events.length > 0);
  assert.ok(events.every((event) => event.traitId === undefined));
  const before = events.length;
  consumeElectricEnchantment(context, { ...hit, at: 2.04 });
  assert.equal(pending.count, 0);
  assert.deepEqual(state.electricEnchantmentGrants, []);
  assert.ok(events.length > before);
  assert.ok(events.slice(before).every((event) => event.traitId === TRAIT.GALVANIC_ENCHANTMENT));
});

test('combat and preview share patched payloads while only combat spends a charge', () => {
  // Removed profile effects must disappear in both paths without changing the preview's charge state.
  for (const removed of [[], ['strike'], ['condition'], ['strike', 'condition']]) {
    const catalog = applyBalanceProfilePatch(native.catalog, {
      balanceProfiles: {
        [TRAIT.GALVANIC_ENCHANTMENT]: {
          effects: [
            { type: 'strike', name: 'Galvanic Enchantment', coefficient: 1.25 },
            { type: 'condition', name: 'Burning', stacks: 3, duration: 7 }
          ],
          removeEffects: removed.map((type) => ({ type, name: type === 'strike' ? 'Galvanic Enchantment' : 'Burning' }))
        }
      }
    });
    const combat = fixture(catalog);
    const skill = { id: ID.FIRE_STRIKE, name: 'Triggering skill' };
    grantElectricEnchantments(combat.context, { at: 2, stacks: 1, duration: 5, skill });
    const spent = combat.state.electricEnchantmentGrants[0];
    consumeElectricEnchantment(combat.context, {
      type: 'damage',
      at: 2,
      actorType: 'player',
      skillId: skill.id,
      sourceId: skill.id,
      skillName: skill.name
    });
    assert.equal(spent.count, 0);
    assert.deepEqual(combat.state.electricEnchantmentGrants, []);
    const declared = native.damageEffects.find((entry) => entry.id === 'electric-enchantment');
    for (const hasCharges of [false, true]) {
      const preview = fixture(catalog);

      if (hasCharges) grantElectricEnchantments(preview.context, { at: 2, stacks: 2, duration: 5, skill });

      const grants = structuredClone(preview.state.electricEnchantmentGrants);
      declared.emit(preview.context, {});
      assert.deepEqual(preview.state.electricEnchantmentGrants, grants);
      const payload = (events) =>
        events.map(({ type, coefficient, condition, stacks, duration, sourceId, icon }) => ({
          type,
          coefficient,
          condition,
          stacks,
          duration,
          sourceId,
          icon
        }));
      assert.deepEqual(payload(preview.events), payload(combat.events));
    }

    assert.equal(
      combat.events.some((event) => event.type === 'damage'),
      !removed.includes('strike')
    );
    assert.equal(
      combat.events.some((event) => event.type === 'condition'),
      !removed.includes('condition')
    );
    for (const event of combat.events) {
      assert.equal(event.sourceId, 'elementalist.electric-enchantment');
      assert.equal(event.skillId, skill.id);
      assert.equal(event.icon, declared.icon);
      assert.equal(event.skillName, declared.name);

      if (event.type === 'damage') assert.equal(event.coefficient, 1.25);

      if (event.type === 'condition') {
        assert.equal(event.stacks, 3);
        assert.equal(event.duration, 7);
      }
    }

    const consumption = combat.announcements.slice(1);
    assert.equal(consumption.length, removed.length === 2 ? 0 : 1);

    if (consumption.length) {
      assert.equal(consumption[0].attribution.sourceId, skill.id);
      assert.equal(consumption[0].announcement.sourceSkill, skill.name);
    }
  }
});

// The payload profile lives under Galvanic Enchantment, but only charges that trait granted are trait-owned.
test('consuming a charge is trait-owned only when Galvanic Enchantment granted it', () => {
  const skill = { id: ID.FIRE_STRIKE, name: 'Triggering skill' };
  const hit = {
    type: 'damage',
    at: 2,
    actorType: 'player',
    skillId: skill.id,
    sourceId: skill.id,
    skillName: skill.name
  };
  for (const traitId of [undefined, TRAIT.GALVANIC_ENCHANTMENT]) {
    const { context, events } = fixture();
    grantElectricEnchantments(context, { at: 2, stacks: 1, duration: 5, skill, traitId });
    consumeElectricEnchantment(context, hit);
    assert.ok(events.length > 0);
    assert.ok(events.every((event) => event.traitId === traitId));
  }

  const preview = fixture();
  native.damageEffects.find((entry) => entry.id === 'electric-enchantment').emit(preview.context, {});
  assert.ok(preview.events.length > 0);
  assert.ok(preview.events.every((event) => event.traitId === undefined));
});
