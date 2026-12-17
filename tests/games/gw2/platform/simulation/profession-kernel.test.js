import assert from 'node:assert/strict';
import test from 'node:test';

import { skillAuthoringReference } from '#gw2/integrations/patches/authoring/fields.js';
import { applyBalanceProfilePatch, applySkillPatch } from '#gw2/integrations/patches/authoring/patches.js';
import { baseAttributeInputs } from '#gw2/platform/attributes/inputs.js';
import { createGw2TimelineIndex } from '#gw2/platform/combat-calculation/timeline-index.js';
import { gw2Time } from '#gw2/platform/combat/clock.js';
import { skillCostAvailability } from '#gw2/platform/execution/skill-cost.js';
import { skillFlipReady, weaponFlipBlock, weaponFollowUpOpen } from '#gw2/platform/execution/skill-flips.js';
import { compileProfessionRules } from '#gw2/platform/profession-definition/trigger-rules.js';
import { buildBoonGeneration } from '#gw2/platform/results/boon-generation.js';
import { runGw2Runtime } from '#gw2/platform/simulation/runtime.js';
import { createCanonicalCatalog } from '#gw2/platform/skills/catalog.js';
import { testProfession } from '#tests/fixtures/profession.js';
import { withProfile, withSkill } from '#tests/helpers/catalog-overrides.js';
import { cast, wait } from '#tests/helpers/commands.js';

// Shared runtime contracts that profession mechanics build on: procedural emission, follow-up windows, declared
// costs, and authored skill tasks. Each scenario uses a minimal fixture profession rather than a saved rotation.
const catalog = createCanonicalCatalog({
  skills: [
    { id: 991001, name: 'Trigger', castTimeMs: 0, effects: [] },
    { id: 991002, name: 'Paid On Start', castTimeMs: 1000, cost: { resource: 'energy', amount: 3 }, effects: [] },
    {
      id: 991003,
      name: 'Paid On Commit',
      castTimeMs: 1000,
      interruptCommitMs: 500,
      cost: { resource: 'energy', amount: 4, spendOn: 'castCommit' },
      effects: []
    },
    {
      id: 991004,
      name: 'Tasked',
      castTimeMs: 1000,
      interruptCommitMs: 200,
      tasks: [
        { type: 'test.record-task', timingAnchor: 'castCommit' },
        { type: 'test.record-task', atMs: 500, timingAnchor: 'castEnd' }
      ],
      effects: []
    },
    {
      id: 991005,
      name: 'Rewards',
      castTimeMs: 1000,
      interruptCommitMs: 200,
      sideEffects: [
        { on: 'castStart', do: { type: 'resourceGrant', resource: 'energy', amount: 1 } },
        { on: 'castCommit', do: { type: 'resourceGrant', resource: 'energy', amount: 2 } },
        {
          on: 'castCommit',
          do: { type: 'resourceGrant', resource: 'energy', amount: { profile: 'test.proc', field: 'resourceGain' } }
        }
      ],
      effects: []
    },
    {
      id: 991006,
      name: 'Restore',
      castTimeMs: 0,
      sideEffects: [
        { on: 'castCommit', do: { type: 'rechargeReset', skillIds: [991007] } },
        { on: 'castCommit', do: { type: 'ammoRestore', skillIds: [991007], count: 1 } },
        { on: 'castCommit', do: { type: 'flipArm', skillId: 'flip', durationSec: 1 } },
        { on: 'castCommit', do: { type: 'emitProfile', profileId: 'test.proc' } }
      ],
      effects: []
    },
    { id: 991007, name: 'Ammo', castTimeMs: 0, ammo: 2, cooldown: 10, effects: [] },
    {
      id: 991008,
      name: 'Variant',
      castTimeMs: 1000,
      cooldown: 0,
      effectVariants: [{ when: (runtime) => runtime.profession.selected, profileId: 'test.variant' }],
      effects: [{ type: 'custom', eventType: 'test.default', event: {} }]
    },
    { id: 'flip', name: 'Flip', effects: [] },
    { id: 991009, name: 'Recharge', castTimeMs: 0, cooldown: 10, weapon: 'Sword', effects: [] }
  ],
  balanceProfiles: [
    {
      id: 'test.proc',
      name: 'Test Proc',
      internalCooldown: 2,
      resourceGain: 3,
      rechargeMultiplier: 0.5,
      effects: [{ type: 'boon', boon: 'might', stacks: 1, duration: 3 }]
    },
    {
      id: 'test.attribution',
      name: 'Attribution Proc',
      internalCooldown: 2,
      effects: [
        { type: 'boon', name: 'might', boon: 'might', stacks: 2, duration: 3, actorType: 'summon' },
        { type: 'boon', name: 'fury', boon: 'fury', stacks: 1, duration: 4 }
      ]
    },
    { id: 'test.other', name: 'Other Proc', internalCooldown: 2, effects: [] },
    {
      id: 'test.variant',
      name: 'Selected Variant',
      effects: [
        { type: 'custom', eventType: 'test.selected', event: {}, when: (runtime) => runtime.profession.selected },
        { type: 'custom', eventType: 'test.excluded', event: {}, when: () => false }
      ]
    }
  ]
});
const config = {
  attributeInputs: baseAttributeInputs({ power: 1000, precision: 1000, ferocity: 0, conditionDamage: 0, expertise: 0 }),
  target: { armor: 1000, health: 0, conditions: {} },
  randomness: { mode: 'expected', seed: 123 },
  selectedTraitIds: ['test.trait']
};

function fixture(hooks = {}) {
  return {
    // Reuse the normalized contract so compiled damage evaluators are included.
    calculations: testProfession.calculations,
    id: 'kernel-fixture',
    catalog,
    skillSelectionCatalog: catalog,
    triggerListeners: new Map(),
    createState: () => ({ energy: { value: 0, maximum: 10, updatedAt: 0, unitsPerSecond: 0 }, log: [] }),
    // Resource contracts observe a detached energy clock after execution settles.
    projectPlanningState: ({ profession }) => ({ energy: profession.energy }),
    resources: {
      energy: {
        kind: 'continuous',
        state: (runtime) => runtime.profession.energy,
        maximum: () => 10,
        initial: () => 10,
        recovery: () => 0
      }
    },
    eventHandlers: Object.fromEntries(
      ['test.default', 'test.selected', 'test.excluded'].map((type) => [type, () => {}])
    ),
    ...compileProfessionRules(hooks),
    tasks: { 'test.check': (runtime, index) => checks[index](runtime), ...hooks.tasks }
  };
}

let checks = [];
function run(hooks, rotation, scheduled = []) {
  checks = scheduled.map((entry) => entry.run);
  return runGw2Runtime({
    profession: fixture({
      ...hooks,
      initialize(runtime) {
        hooks.initialize?.(runtime);
        for (const [index, entry] of scheduled.entries()) runtime.schedule('test.check', entry.at, index);
      }
    }),
    config,
    rotation
  });
}

test('procedural buffs wait for their own instant and owner-bound packets cancel with their owner', () => {
  const returned = [];
  const result = run(
    {
      onCastStart(runtime) {
        const base = { source: 'fixture', sourceId: 'proc', actorType: 'player' };
        returned.push(
          runtime.effects.emit({
            receipt: true,
            kind: 'packet',
            event: { ...base, type: 'buff', at: 0, kind: 'might', stacks: 1, duration: 5 }
          })
        );
        returned.push(
          runtime.effects.emit({
            receipt: true,
            kind: 'packet',
            event: { ...base, type: 'buff', at: 2, kind: 'fury', stacks: 1, duration: 5 }
          })
        );
        const owner = { id: 'fixture.owner', generation: 0 };
        returned.push(
          runtime.effects.emit({
            receipt: true,
            kind: 'packet',
            event: { ...base, type: 'damage', at: 3, coefficient: 1, skillWeapon: '' },
            ...{ owner }
          })
        );
        runtime.cancelOwner(owner);
      }
    },
    [cast(991001), wait(5000)]
  );
  assert.equal(returned[0].kind, 'might');
  assert.ok(returned.every((event) => Object.isFrozen(event) && Number.isInteger(event.eventOrder)));
  assert.deepEqual(
    returned.slice(1).map((event) => event.at),
    [2, 3]
  );
  assert.deepEqual(
    result.events.filter((event) => event.sourceId === 'proc').map((event) => [event.type, event.at, event.kind]),
    [
      ['buff', 0, 'might'],
      ['buff', 2, 'fury']
    ]
  );
});

test('a follow-up window retires at its own deadline while a later rearm survives it', () => {
  const observed = [];
  run(
    {
      onCastStart(runtime) {
        runtime.armFlip('follow-up', { expiresAt: runtime.time + 2 });
      }
    },
    [cast(991001), wait(1000), cast(991001), wait(4000)],
    [
      { at: 2.5, run: (runtime) => observed.push(runtime.flips['follow-up']?.expiresAt) },
      { at: 3.5, run: (runtime) => observed.push(runtime.flips['follow-up']) }
    ]
  );
  assert.deepEqual(observed, [3, undefined]);
});

// Shared execution state survives profession replacement and keeps identities unique after every window is consumed.
test('flip ownership survives profession replacement and stays isolated between runs', () => {
  let grant;
  run(
    {
      initialize(runtime) {
        assert.deepEqual(runtime.flips, {});
        grant = runtime.armFlip('follow-up', { expiresAt: 2, uses: 2 });
        runtime.profession = { ...runtime.profession, log: ['replaced'] };
        assert.equal(runtime.queries.flips['follow-up'], grant);
        runtime.consumeFlip('follow-up');
        assert.deepEqual(runtime.flips['follow-up'], { ...grant, remainingUses: 1 });
      }
    },
    [wait(3000)],
    [
      {
        at: 2.000001,
        run(runtime) {
          assert.equal(runtime.flips['follow-up'], undefined);
          const replacement = runtime.armFlip('follow-up');
          assert.ok(replacement.identity > grant.identity);
          assert.equal(runtime.expireFlip('follow-up', grant.identity), undefined);
          assert.equal(runtime.flips['follow-up'], replacement);
        }
      }
    ]
  );
  run(
    {
      initialize(runtime) {
        assert.deepEqual(runtime.flips, {});
        assert.equal(runtime.armFlip('follow-up').identity, grant.identity);
      }
    },
    []
  );
});

test('declared costs are paid on acceptance, or only by activations that pass their commit point', () => {
  const energy = [];
  run(
    {},
    [cast(991002), cast(991003, { interruptAfterMs: 100 }), cast(991003), wait(500)],
    [
      { at: 0.5, run: (runtime) => energy.push(runtime.resourceController.value('energy')) },
      { at: 2.2, run: (runtime) => energy.push(runtime.resourceController.value('energy')) }
    ]
  );
  // The interrupted activation stopped before its commit point, so only the completed one paid.
  assert.deepEqual(energy, [7, 3]);
});

test('successful resource costs settle once before completion rewards', () => {
  // Successful completion owns the debit; cancelled attempts neither pay nor receive completion rewards.
  for (const interruptAfterMs of [undefined, 100]) {
    const observed = [];
    const result = runGw2Runtime({
      profession: {
        ...fixture({ onCastCommit: (runtime) => observed.push(runtime.resourceController.value('energy')) }),
        catalog: withSkill(catalog, 991003, {
          cost: { resource: 'energy', amount: 4, spendOn: 'castCommit' },
          sideEffects: [{ on: 'castCommit', do: { type: 'resourceGrant', resource: 'energy', amount: 2 } }]
        })
      },
      config,
      rotation: [cast(991003, { interruptAfterMs }), wait(500)]
    });
    assert.deepEqual(result.warnings, []);
    assert.deepEqual(observed, interruptAfterMs === 100 ? [] : [8]);
    assert.equal(result.planningState.profession.energy.value, interruptAfterMs === 100 ? 10 : 8);
  }
});

test('an unaffordable declared cost waits for regeneration or rejects when no regeneration can cover it', () => {
  const skill = { name: 'Dodge', cost: { resource: 'endurance', amount: 50 } };
  const runtime = (readyAt) => ({ time: 1, endurance: { readyAt: () => readyAt } });
  assert.equal(skillCostAvailability(runtime(1), skill), null);
  assert.deepEqual(skillCostAvailability(runtime(4), skill), {
    ready: false,
    retryAt: 4,
    code: 'gw2.insufficient-endurance',
    reason: 'Dodge is unavailable - requires 50 endurance.'
  });
  assert.equal(skillCostAvailability(runtime(null), skill).retryAt, null);
});

// Authored costs stay live across patches, including free casts, and settle before profession rewards.
test('patched cost amounts are shared between admission and start payment', () => {
  const declared = withSkill(catalog, 991002, { cost: { resource: 'energy', amount: 0 } });
  for (const amount of [0, 2, 4]) {
    const patched = applySkillPatch(declared, { skills: { 991002: { fields: { 'cost.amount': amount } } } });
    const skill = patched.skillsById.get(991002);
    const queried = [];
    const admission = skillCostAvailability(
      {
        time: 0,
        resourceController: {
          readyAt: (resource, value) => {
            queried.push([resource, value]);
            return 2;
          }
        }
      },
      skill
    );
    assert.deepEqual(queried, amount === 0 ? [] : [['energy', amount]]);

    if (amount === 0) assert.equal(admission, null);
    else assert.equal(admission.retryAt, 2);

    for (const interruptAfterMs of [undefined, 100]) {
      const observed = [];
      const result = runGw2Runtime({
        profession: {
          ...fixture({ onCastStart: (runtime) => observed.push(runtime.resourceController.value('energy')) }),
          catalog: patched
        },
        config,
        rotation: [cast(991002, { interruptAfterMs })]
      });
      assert.deepEqual(result.warnings, []);
      assert.deepEqual(observed, [10 - amount]);
      assert.equal(result.planningState.profession.energy.value, 10 - amount);
    }
  }
});

test('automatic payments share the declared amount with affordability and pay only once', () => {
  // Both payment phases spend the amount affordability checked.
  for (const spendOn of ['castStart', 'castCommit']) {
    const observed = [];
    const result = runGw2Runtime({
      profession: {
        ...fixture({
          onCastStart(runtime, activation) {
            observed.push(skillCostAvailability(runtime, activation.skill));
          }
        }),
        catalog: withSkill(catalog, 991003, { cost: { resource: 'energy', amount: 3, spendOn } })
      },
      config,
      rotation: [cast(991003)]
    });
    assert.deepEqual(result.warnings, []);
    assert.deepEqual(observed, [null]);
    assert.equal(result.planningState.profession.energy.value, 7);
  }
});

test('the weapon follow-up rule hides a parent behind its open window and gates a closed follow-up', () => {
  const parent = { id: 1, name: 'Opener', type: 'Weapon', flipSkillId: 2 };
  const followUp = { id: 2, name: 'Follow-Up', type: 'Weapon', flipParentId: 1 };
  const chained = { id: 3, name: 'Chain', type: 'Weapon', flipSkillId: 4, nextChainId: 4 };
  const skillsById = new Map([parent, followUp, chained].map((skill) => [skill.id, skill]));
  const open = { 2: { identity: 1, visibleAt: 0, availableAt: 0, expiresAt: 5, remainingUses: 1 } };

  assert.deepEqual(weaponFlipBlock({}, skillsById, followUp, 1), { kind: 'closed', parent });
  assert.equal(weaponFlipBlock(open, skillsById, followUp, 1), null);
  assert.deepEqual(weaponFlipBlock(open, skillsById, parent, 1), { kind: 'open' });
  assert.equal(weaponFollowUpOpen(open, parent, 5), false);
});

// Successful resource transactions apply profile rewards once; cancelled attempts retain only start effects.
test('resource rewards apply the selected profile only to successful transactions', () => {
  for (const [interruptAfterMs, expected] of [
    [100, 1],
    [undefined, 7]
  ]) {
    const energy = [];
    const phases = [];
    const patched = applyBalanceProfilePatch(catalog, {
      balanceProfiles: { 'test.proc': { fields: { resourceGain: 4 } } }
    });
    const result = run(
      {
        catalog: patched,
        initialize: (runtime) => runtime.resourceController.spend('energy', 10),
        traitTriggers: [{ trait: 'test.trait', on: 'castCommit', when: () => true, emit: 'test.proc' }],
        onCastCommit(runtime) {
          phases.push('commit');
          energy.push(runtime.resourceController.value('energy'));
        },
        onCastCancel(runtime) {
          phases.push('cancel');
          energy.push(runtime.resourceController.value('energy'));
        }
      },
      [cast(991005, { interruptAfterMs })]
    );
    assert.deepEqual(energy, [expected]);
    assert.deepEqual(phases, [interruptAfterMs === 100 ? 'cancel' : 'commit']);
    assert.equal(
      result.events.filter((event) => event.sourceId === 'test.trait').length,
      interruptAfterMs === 100 ? 0 : 1
    );
  }
});

test('declared reset, ammo, flip, and profile effects settle before completion hooks', () => {
  const observed = [];
  const result = run(
    {
      onCastCommit(runtime, activation) {
        if (activation.skill.id === 991006)
          observed.push([
            runtime.cooldownController.readAmmo(991007).charges,
            runtime.cooldownController.readyAt(991007),
            runtime.flips.flip.expiresAt
          ]);
      }
    },
    [cast(991007), cast(991006), wait(1500)],
    [{ at: 1.1, run: (runtime) => observed.push(runtime.flips.flip) }]
  );
  assert.deepEqual(observed, [[2, undefined, 1], undefined]);
  assert.equal(result.events.filter((event) => event.sourceId === 'test.proc' && event.kind === 'might').length, 1);
});

test('proc claims share a profile deadline, isolate profiles and runs, and retain exclusive readiness', () => {
  const claims = [];
  const hooks = {
    onCastStart(runtime) {
      claims.push([
        runtime.procs.claim('test.proc'),
        runtime.procs.claim('test.proc'),
        runtime.procs.claim('test.other')
      ]);
    }
  };
  run(hooks, [cast(991001), wait(2000), cast(991001), wait(1), cast(991001)]);
  run(hooks, [cast(991001)]);
  assert.deepEqual(claims, [
    [true, false, true],
    [false, false, false],
    [true, false, true],
    [true, false, true]
  ]);
});

test('recharge rules compose with hooks and trait triggers claim before emitting in declaration order', () => {
  const observations = [];
  const result = run(
    {
      rechargeRules: [
        {
          trait: 'test.trait',
          when: (_runtime, skill) => skill.weapon === 'Sword',
          multiplier: { profile: 'test.proc', field: 'rechargeMultiplier' }
        }
      ],
      rechargeWork: (_runtime, _skill, work) => work - 1,
      traitTriggers: [
        {
          trait: 'test.trait',
          on: 'castCommit',
          when: () => true,
          emit: 'test.proc',
          cooldown: 'profile',
          attribution: { name: 'first' }
        },
        {
          trait: 'test.trait',
          on: 'castCommit',
          when: () => true,
          emit: 'test.proc',
          cooldown: 'profile',
          attribution: { name: 'suppressed' }
        }
      ],
      onCastCommit(runtime, activation) {
        observations.push([activation.rechargeWork, runtime.procs.deadline('test.proc')]);
      }
    },
    [cast(991009), wait(1000)]
  );
  assert.deepEqual(observations, [[4, 2]]);
  assert.deepEqual(
    result.events.filter((event) => event.sourceId === 'test.trait').map((event) => event.name),
    ['first']
  );
});

test('patched variants retain executable predicates and snapshot eligibility before later state changes', () => {
  const patched = applySkillPatch(catalog, { skills: { 991008: { fields: { cooldown: 2 } } } });
  assert.equal(
    patched.skillsById.get(991008).effectVariants[0].when,
    catalog.skillsById.get(991008).effectVariants[0].when
  );
  assert.equal(skillAuthoringReference(patched.skillsById.get(991008), patched.skillFields).effectVariants, undefined);
  const result = run(
    {
      catalog: patched,
      initialize(runtime) {
        runtime.profession.selected = true;
      }
    },
    [cast(991008)],
    [
      {
        at: 0.5,
        run(runtime) {
          runtime.profession.selected = false;
        }
      }
    ]
  );
  assert.deepEqual(
    result.events.filter((event) => event.type.startsWith('test.')).map((event) => event.type),
    ['test.selected']
  );
  assert.throws(
    () =>
      createCanonicalCatalog({
        skills: [
          { id: 1, name: 'Invalid', castTimeMs: 0, effects: [{ type: 'boon', boon: 'might', duration: 1, when: true }] }
        ]
      }),
    /predicate/
  );
});

// Intrinsic transforms consume the patched skill payload once at acceptance, without a duplicate balance profile.
test('effect variants can transform their own selected effects and retain removals', () => {
  const own = createCanonicalCatalog({
    skills: [
      {
        id: 991008,
        name: 'Own variant',
        castTimeMs: 1000,
        effects: [{ type: 'boon', boon: 'might', duration: 5, stacks: 1 }],
        effectVariants: [
          {
            when: () => true,
            transform: (_runtime, _cast, effects) => effects.map((effect) => ({ ...effect, stacks: 3 }))
          }
        ]
      }
    ]
  });
  for (const removed of [false, true]) {
    const selected = removed
      ? applySkillPatch(own, { skills: { 991008: { removeEffects: [{ type: 'boon', effectIndex: 0 }] } } })
      : own;
    const result = run({ catalog: selected }, [cast(991008)]);
    assert.deepEqual(result.warnings, []);
    const grants = result.events.filter((event) => event.kind === 'might');
    assert.deepEqual(
      grants.map((event) => event.stacks),
      removed ? [] : [3]
    );
  }

  assert.throws(
    () => createCanonicalCatalog({ skills: [{ id: 1, name: 'Invalid', effectVariants: [{ when: () => true }] }] }),
    /effect variant/
  );
});

// Recharge progress selects the cooldown anchor while keeping its configured offset fixed.
test('declared recharge progress scales the accepted anchor and validates its range', () => {
  for (const duration of [1000, 2000]) {
    const seen = [];
    const selected = withSkill(catalog, 991009, { castTimeMs: duration, rechargeProgress: 0.5, rechargeOffsetMs: 100 });
    run(
      {
        catalog: selected,
        onCastCommit(_runtime, activation) {
          seen.push(activation.rechargeStart);
        }
      },
      [cast(991009)]
    );
    assert.deepEqual(seen, [gw2Time(duration / 2000 + 0.1)]);
  }

  for (const rechargeProgress of [-1, 1.1, Infinity, NaN, '0.5'])
    assert.throws(
      () => createCanonicalCatalog({ skills: [{ id: 1, name: 'Invalid', rechargeProgress }] }),
      /rechargeProgress/
    );
});

// A fixed recharge boundary excludes the remaining aftercast but still permits earlier recharge on a cut.
test('a recharge start limit preserves earlier cooldown eligibility', () => {
  const selected = withSkill(catalog, 991009, {
    castTimeMs: 1000,
    interruptMode: 'per-packet',
    rechargeStartLimitMs: 400
  });
  for (const [interruptAfterMs, readyAtMs] of [
    [undefined, 8400],
    [800, 8400],
    [200, 8200]
  ]) {
    const result = run({ catalog: selected }, [cast(991009, { interruptAfterMs }), cast(991009)]);
    assert.equal(result.steps[1].start, readyAtMs, String(interruptAfterMs));
  }
});

// Early recharge advances cooldown eligibility relative to effective cast end, clamped to cast start.
test('before-cast-end recharge advances eligibility and clamps to cast start', () => {
  const selected = withSkill(catalog, 991009, {
    castTimeMs: 1000,
    interruptCommitMs: 100,
    rechargeAnchor: 'beforeCastEnd',
    rechargeOffsetMs: 400
  });
  // Permanent Alacrity turns the 10 s cooldown into 8 s; the unclamped interrupted anchor would be eligible at 7.8 s.
  for (const [interruptAfterMs, readyAtMs] of [
    [undefined, 8600],
    [600, 8200],
    [200, 8000]
  ]) {
    const result = run({ catalog: selected }, [cast(991009, { interruptAfterMs }), cast(991009)]);
    assert.equal(result.steps[1].start, readyAtMs, String(interruptAfterMs));
  }

  assert.equal(
    createCanonicalCatalog({
      skills: [{ id: 1, name: 'Early', rechargeAnchor: 'beforeCastEnd', rechargeOffsetMs: 80 }]
    }).skillsById.get(1).rechargeOffsetMs,
    80
  );
  for (const rechargeOffsetMs of [-80, Infinity, -Infinity, NaN, 'early'])
    assert.throws(
      () => createCanonicalCatalog({ skills: [{ id: 1, name: 'Invalid', rechargeOffsetMs }] }),
      /rechargeOffsetMs/
    );
});

test('only off-target casts before Combat Start skip Might', () => {
  const localCatalog = withSkill(catalog, 991001, {
    effects: [{ type: 'boon', boon: 'might', duration: 5, stacks: 1 }]
  });
  const offTarget = cast(991001, { offTarget: true });
  // Command order distinguishes the precast from the in-combat cast even on the same tick.
  const result = run({ catalog: localCatalog }, [
    cast(991001),
    offTarget,
    { type: 'combat-start' },
    offTarget,
    wait(1000)
  ]);
  const actions = result.events.filter((event) => event.type === 'action');
  assert.equal(actions.length, 3);
  assert.deepEqual(
    result.events.filter((event) => event.kind === 'might').map((event) => event.activationId),
    [actions[0].activationId, actions[2].activationId]
  );
});

test('off-target precasts keep Swiftness, Aegis and non-boon buffs', () => {
  // One cast grants both kinds of effects so the filter must select individual grants.
  const localCatalog = withSkill(catalog, 991001, {
    effects: [
      { type: 'boon', boon: 'fury', duration: 5 },
      { type: 'boon', boon: 'swiftness', duration: 5 },
      { type: 'boon', boon: 'aegis', duration: 5 },
      { type: 'buff', kind: 'superspeed', duration: 5 }
    ]
  });
  const result = run({ catalog: localCatalog }, [
    cast(991001, { offTarget: true }),
    wait(500),
    { type: 'combat-start' }
  ]);
  const grants = result.events.filter((event) => event.type === 'buff').map((event) => event.kind);
  assert.deepEqual(new Set(grants), new Set(['swiftness', 'aegis', 'superspeed']));
});

test('boon pulses after Combat Start still use the precast target', () => {
  // Two casts of the same skill pulse on both sides of the marker. Only the on-target cast can grant Fury.
  const localCatalog = withSkill(catalog, 991001, {
    effects: [{ type: 'boon', boon: 'fury', duration: 2, applications: 2, intervalMs: 1000 }]
  });
  const result = run({ catalog: localCatalog }, [
    cast(991001, { offTarget: true }),
    cast(991001),
    wait(500),
    { type: 'combat-start' },
    wait(1000)
  ]);
  const onTarget = result.events.find((event) => event.type === 'action' && !event.offTarget);
  const grants = result.events.filter((event) => event.kind === 'fury');
  assert.ok(grants.some((event) => event.at < result.combatStartTime));
  assert.ok(grants.some((event) => event.at > result.combatStartTime));
  assert.ok(grants.every((event) => event.activationId === onTarget.activationId));
});

test('off-target precasts extend only eligible boons in combat, replay and generation reports', () => {
  const kinds = ['fury', 'swiftness', 'aegis'];
  const grants = withSkill(catalog, 991001, { effects: kinds.map((boon) => ({ type: 'boon', boon, duration: 1 })) });

  // Check after the original grants expire. A blanket extension must still respect its own exclusions.
  for (const [scope, extended] of [
    [{}, ['swiftness', 'aegis']],
    [{ excludedKind: 'aegis' }, ['swiftness']],
    [{ kind: 'aegis' }, ['aegis']],
    [{ kind: 'fury' }, []]
  ]) {
    const localCatalog = withSkill(grants, 991009, {
      effects: [{ type: 'custom', eventType: 'boon_extension', event: { ...scope, duration: 2 } }]
    });
    const result = run(
      { catalog: localCatalog },
      [cast(991001), wait(200), cast(991009, { offTarget: true }), { type: 'combat-start' }, wait(3000)],
      [
        {
          at: 2,
          run(runtime) {
            assert.deepEqual(
              kinds.filter((kind) => runtime.combat.activeBoonStacks(kind, runtime.time)),
              extended
            );
          }
        }
      ]
    );
    const timeline = createGw2TimelineIndex({ events: result.resolvedEvents });
    assert.deepEqual(
      kinds.filter((kind) => timeline.buffStacksAt(kind, 2, 0, 1)),
      extended
    );
    const { boons } = buildBoonGeneration(result.resolvedEvents, 0, 4);
    for (const kind of kinds)
      assert.equal(boons.get(kind).self.generatedStackSeconds, extended.includes(kind) ? 3 : 1, kind);
  }
});

// Dynamic metadata is evaluated only for an accepted proc, once for all packets, after the ICD claim.
test('dynamic cast attribution preserves targeting and overrides authored packet identity once per proc', () => {
  const calls = [];
  let procs;
  const result = run(
    {
      // Observe claim ordering through the lifecycle owner, outside the attribution query capability.
      initialize(runtime) {
        procs = runtime.procs;
      },
      traitTriggers: [
        {
          trait: 'test.trait',
          on: 'castCommit',
          emit: 'test.attribution',
          cooldown: 'profile',
          when: (_runtime, activation) => activation.skill.id === 991001,
          attribution(_runtime, activation) {
            calls.push([activation.id, procs.deadline('test.attribution')]);
            return {
              actorType: 'player',
              ownerActorType: 'player',
              skillId: 'test.trait',
              skillName: 'Proc',
              name: `Proc from ${activation.skill.name}`,
              triggeredBy: activation.skill.name,
              offTarget: activation.command.offTarget
            };
          }
        }
      ]
    },
    [cast(991009), cast(991001, { offTarget: true }), wait(1000), cast(991001)]
  );
  const packets = result.events.filter((event) => event.sourceId === 'test.trait');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], 2);
  assert.deepEqual(
    packets.map((event) => event.kind),
    ['might', 'fury']
  );
  for (const event of packets) {
    assert.equal(event.actorType, 'player');
    assert.equal(event.ownerActorType, 'player');
    assert.equal(event.activationId, calls[0][0]);
    assert.equal(event.skillId, 'test.trait');
    assert.equal(event.name, 'Proc from Trigger');
    assert.equal(event.triggeredBy, 'Trigger');
    assert.equal(event.offTarget, true);
  }

  assert.deepEqual(result.warnings, []);
});

test('dynamic resolver attribution retains the triggering activation and causal placement', () => {
  const causes = [];
  const result = run(
    {
      initialize(runtime) {
        runtime.effects.emit({
          kind: 'packet',
          event: {
            type: 'buff',
            at: 0.1,
            source: 'fixture',
            sourceId: 'fury',
            actorType: 'player',
            skillId: 991001,
            skillName: 'Trigger',
            activationId: 'cause',
            kind: 'fury',
            stacks: 1,
            duration: 2
          }
        });
      },
      traitTriggers: [
        {
          trait: 'test.trait',
          on: 'buff.applied',
          emit: 'test.proc',
          when: (_runtime, event) => event.kind === 'fury',
          attribution(_runtime, event) {
            causes.push(event);
            return {
              skillId: 'test.trait',
              skillName: 'Proc',
              name: `Proc from ${event.skillName}`,
              triggeredBy: event.skillName,
              ownerActorType: event.actorType
            };
          }
        }
      ]
    },
    [wait(1000)]
  );
  const packet = result.events.find((event) => event.sourceId === 'test.trait');
  assert.equal(causes.length, 1);
  assert.equal(packet.activationId, 'cause');
  assert.equal(packet.ownerActorType, 'player');
  assert.equal(packet.name, 'Proc from Trigger');
  assert.equal(packet.causalOrder, causes[0].causalOrder ?? causes[0].eventOrder);
  assert.ok(packet.eventOrder > causes[0].eventOrder);
  assert.deepEqual(result.warnings, []);
});

// Declarative hit predicates must receive the exact outcome passed to the imperative reaction owner.
test('resolved trait predicates use actual damage and critical results and forward the original details', () => {
  const predicates = [];
  const prior = [];
  const result = run(
    {
      initialize(runtime) {
        for (const [at, fields] of [
          [1, { forceCrit: true }],
          [2, { canCrit: false }],
          [3, { coefficient: 0 }]
        ])
          runtime.effects.emit({
            kind: 'packet',
            event: {
              type: 'damage',
              at,
              source: 'fixture',
              sourceId: 'hit',
              actorType: 'player',
              coefficient: 1,
              skillWeapon: 'Unequipped',
              ...fields
            }
          });
      },
      traitTriggers: [
        {
          trait: 'test.trait',
          on: 'damage.resolved',
          emit: 'test.proc',
          when: (_runtime, event, details) => {
            predicates.push([event, details]);
            return (
              details.hitContext.damage > 0 && details.hitContext.critEligible && details.hitContext.critical.didCrit
            );
          }
        }
      ],
      reactions: {
        'damage.resolved': (_runtime, event, details) => {
          prior.push([event, details]);
        }
      }
    },
    [wait(4000)]
  );
  assert.equal(predicates.length, 3);
  for (const [index, [event, details]] of predicates.entries()) {
    assert.equal(event, prior[index][0]);
    assert.equal(details, prior[index][1]);
  }

  assert.deepEqual(
    result.events.filter((event) => event.sourceId === 'test.trait').map((event) => event.at),
    [1]
  );
});

// The same final cap must follow duration scaling for both authored skills and delayed procedural profiles.
test('authored and procedural status caps apply after scaling and remain patchable', () => {
  const effects = [
    { type: 'boon', name: 'might', boon: 'might', duration: 4, stacks: 1, maximumDuration: 5 },
    { type: 'buff', name: 'superspeed', kind: 'superspeed', duration: 12, stacks: 1, maximumDuration: 10 }
  ];
  const patched = applyBalanceProfilePatch(withProfile(catalog, 'test.proc', { effects }), {
    balanceProfiles: { 'test.proc': { effects: [{ type: 'buff', name: 'superspeed', maximumDuration: 6 }] } }
  });
  const localCatalog = withSkill(patched, 991001, {
    effects,
    sideEffects: [{ on: 'castCommit', do: { type: 'emitProfile', profileId: 'test.proc' } }]
  });
  const result = runGw2Runtime({
    profession: {
      ...fixture({
        onCastStart(runtime) {
          runtime.effects.emit({
            kind: 'packet',
            event: {
              type: 'buff',
              at: 2,
              source: 'fixture',
              sourceId: 'future',
              actorType: 'player',
              kind: 'might',
              duration: 4,
              stacks: 1,
              maximumDuration: 5
            }
          });
        }
      }),
      catalog: localCatalog
    },
    config: {
      ...config,
      attributeInputs: baseAttributeInputs({
        ...config.attributeInputs?.weaponSets[0].commonTotals,
        concentration: 1500
      })
    },
    rotation: [cast(991001), wait(3000)]
  });
  assert.deepEqual(
    result.events.filter((event) => event.type === 'buff' && event.kind === 'might').map((event) => event.duration),
    [5, 5, 5]
  );
  assert.deepEqual(
    result.events
      .filter((event) => event.type === 'buff' && event.kind === 'superspeed')
      .map((event) => event.duration)
      .sort((a, b) => a - b),
    [6, 10]
  );
  for (const maximumDuration of [0, -1, NaN, '10'])
    assert.throws(() =>
      createCanonicalCatalog({
        skills: [{ id: 1, name: 'Invalid cap', effects: [{ ...effects[0], maximumDuration }] }]
      })
    );
});

// Queued gameplay and its consequences can claim the window; commands observe completed retirement.
test('flip cleanup follows queued consequences and precedes deadline commands and their work', () => {
  const observed = [];

  const inspect = (runtime, label) => {
    observed.push([label, runtime.time, Boolean(runtime.flips.flip), skillFlipReady(runtime.flips.flip, runtime.time)]);
  };

  const profession = fixture({
    initialize(runtime) {
      runtime.armFlip('flip', { expiresAt: 1 });
      runtime.schedule('test.deadline', 1, undefined, undefined, Number.MAX_VALUE / 2);
    },
    onCastStart(runtime) {
      inspect(runtime, 'command');
      runtime.schedule('test.command-work', runtime.time);
    },
    tasks: {
      'test.deadline'(runtime) {
        inspect(runtime, 'queued');
        runtime.schedule('test.consequence', runtime.time);
      },
      'test.consequence': (runtime) => inspect(runtime, 'consequence'),
      'test.command-work': (runtime) => inspect(runtime, 'command work')
    }
  });
  const result = runGw2Runtime({ profession, config, rotation: [wait(1000), cast(991001)] });
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(observed, [
    ['queued', 1, true, false],
    ['consequence', 1, true, false],
    ['command', 1, false, false],
    ['command work', 1, false, false]
  ]);
});

// Zero-duration declarations are legal and retire within the same observation boundary.
test('zero-duration declared flips close immediately and retire after same-time queued work', () => {
  let owner;
  const observed = [];
  const profession = fixture({
    initialize(runtime) {
      owner = runtime;
    },
    onCastStart(runtime) {
      runtime.schedule('test.inspect', runtime.time, null, undefined, 100);
    },
    tasks: {
      'test.inspect': (runtime) =>
        observed.push([Boolean(runtime.flips.flip), skillFlipReady(runtime.flips.flip, runtime.time)])
    }
  });
  profession.catalog = withSkill(catalog, 991001, {
    sideEffects: [{ on: 'castCommit', do: { type: 'flipArm', skillId: 'flip', durationSec: 0 } }]
  });
  // The command creates the grant and the probe; cleanup must drain before returning at this same timestamp.
  const result = runGw2Runtime({ profession, config, rotation: [cast(991001)] });
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(observed, [[true, false]]);
  assert.equal(owner.flips.flip, undefined);
});

// A declaration chooses the consumption boundary; cancelling before commitment must not spend the window.
test('declared flip consumption respects cast phase and safely consumes an absent window', () => {
  for (const on of ['castStart', 'castCommit']) {
    for (const interruptAfterMs of [100, undefined]) {
      let runtime;
      const profession = fixture({
        initialize: (value) => {
          runtime = value;
        }
      });
      profession.catalog = withSkill(
        withSkill(catalog, 991001, {
          sideEffects: [{ on: 'castCommit', do: { type: 'flipArm', skillId: 'flip', durationSec: null } }]
        }),
        'flip',
        { castTimeMs: 1000, sideEffects: [{ on, do: { type: 'flipConsume', skillId: 'flip' } }] }
      );
      const result = runGw2Runtime({
        profession,
        config,
        rotation: [cast(991001), wait(3000), cast('flip', { interruptAfterMs })]
      });
      assert.deepEqual(result.warnings, []);
      const retained = on === 'castCommit' && interruptAfterMs !== undefined;
      assert.equal(Boolean(runtime.flips.flip), retained);

      if (retained) assert.equal(runtime.flips.flip.expiresAt, null);

      runtime.consumeFlip('flip');
      assert.equal(runtime.consumeFlip('flip'), undefined);
    }
  }
});

// Retiring a finite occurrence does not let its queued expiry remove an indefinite replacement.
test('consumed flip expiry cannot clear a later declarative rearm', () => {
  let runtime;
  const profession = fixture({
    initialize: (value) => {
      runtime = value;
    }
  });
  profession.catalog = withSkill(
    withSkill(
      withSkill(catalog, 991001, {
        sideEffects: [{ on: 'castCommit', do: { type: 'flipArm', skillId: 'flip', durationSec: 1 } }]
      }),
      'flip',
      { castTimeMs: 0, sideEffects: [{ on: 'castCommit', do: { type: 'flipConsume', skillId: 'flip' } }] }
    ),
    991006,
    { sideEffects: [{ on: 'castCommit', do: { type: 'flipArm', skillId: 'flip', durationSec: null } }] }
  );
  const result = runGw2Runtime({
    profession,
    config,
    rotation: [cast(991001), cast('flip'), cast(991006), wait(2000)]
  });
  assert.deepEqual(result.warnings, []);
  assert.equal(runtime.flips.flip.expiresAt, null);
});
