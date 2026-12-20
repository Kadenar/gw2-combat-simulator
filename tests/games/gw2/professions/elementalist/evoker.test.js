import assert from 'node:assert/strict';
import test from 'node:test';

import { applyBalanceProfilePatch, applySkillPatch } from '#gw2/integrations/patches/authoring/patches.js';
import { GW2_ALACRITY_RECHARGE_RATE, gw2BaseRecharge } from '#gw2/platform/combat/recharge.js';
import { elementalistStrikeRequest } from '#gw2/professions/elementalist/core/events.js';
import {
  ELEMENTALIST_SKILL_IDS as ID,
  ELEMENTALIST_TRAIT_IDS as TRAIT
} from '#gw2/professions/elementalist/data/ids.js';
import { elementalistCatalog, elementalistProfession } from '#gw2/professions/elementalist/profession.js';
import { grantElectricEnchantments } from '#gw2/professions/elementalist/specializations/evoker/mechanics/electric-enchantment.js';
import {
  acceptIgniteEffects,
  evokerFamiliarLifecycle
} from '#gw2/professions/elementalist/specializations/evoker/mechanics/familiars.js';
import { evokerEntryObserved } from '#gw2/professions/elementalist/specializations/evoker/mechanics/trigger-points.js';
import { evokerState } from '#gw2/professions/elementalist/specializations/evoker/state.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';
import { activeBatches } from '#kernel/resources/batch-list.js';
import { captureEffectEmissions } from '#tests/helpers/effect-emission.js';
import { runElementalist, runNative } from '#tests/helpers/elementalist-simulation.js';
import { createTestLiveEffects } from '#tests/helpers/live-effects.js';
import { observedRuntime } from '#tests/helpers/observed-runtime.js';
import { patchTraitProfession } from '#tests/helpers/trait-patch.js';
import { bindTriggerPoints } from '#tests/helpers/trigger-points.js';

test('familiar replacement honors patched cancellation windows and preserves the boundary', () => {
  // Exercise owner cancellation and replacement suppression without depending on native impact schedules.
  for (const [basicName, empoweredName] of [
    ['Ignite', 'Conflagration'],
    ['Splash', 'Buoyant Deluge'],
    ['Zap', 'Lightning Blitz'],
    ['Calcify', 'Seismic Impact']
  ]) {
    for (const window of [0.5, 4]) {
      const catalog = applySkillPatch(elementalistCatalog, {
        skills: {
          [elementalistCatalog.skills.find((candidate) => candidate.name === basicName).id]: {
            fields: { duration: window }
          }
        }
      });
      const basic = catalog.skills.find((candidate) => candidate.name === basicName);
      const empowered = catalog.skills.find((candidate) => candidate.name === empoweredName);
      for (const elapsed of [window - 0.01, window]) {
        const state = evokerState.create();
        const cancelled = [];
        const context = {
          helpers: catalog,
          profession: { specialization: { kind: 'Evoker', state } },
          cancelOwner: (owner) => cancelled.push(owner)
        };
        evokerFamiliarLifecycle.sideEffectHandlers['elementalist.evoker.begin-familiar'](context, {
          kind: 'cast',
          skill: empowered,
          cast: { id: 'empowered', start: 0, effectiveEnd: 0, skill: empowered }
        });
        const cast = { id: 'basic', start: elapsed, effectiveEnd: elapsed, skill: basic };
        evokerFamiliarLifecycle.sideEffectHandlers['elementalist.evoker.begin-familiar'](context, {
          kind: 'cast',
          cast,
          skill: basic
        });
        const effects = [{ type: 'strike', coefficient: 1 }];
        const withinWindow = elapsed < window;
        assert.deepEqual(cancelled, withinWindow ? [{ id: 'empowered', generation: 0 }] : []);
        assert.deepEqual(evokerFamiliarLifecycle.modifyEffects(context, cast, effects), withinWindow ? [] : effects);

        if (basicName === 'Ignite') {
          acceptIgniteEffects(context, cast, basic.effects ?? []);
          assert.equal(state.igniteTier, withinWindow ? 0 : 1);
        }
      }
    }
  }
});

test('Altruistic Aspect grants its meditation boon only when selected and the cast commits', () => {
  // Use one meditation with no other boon traits to expose the missing completion hook.
  const run = (traits, interrupted = false) =>
    runElementalist(
      [
        {
          type: 'cast',
          skillId: elementalistCatalog.skillsById.get(76711).id,
          ...(interrupted ? { interruptAfterMs: 0 } : {})
        }
      ],
      { specialization: 'Evoker', evokerElement: 'Fire', selectedTraitIds: traits, selectedSkillIds: [76711] }
    ).resolvedEvents.filter((event) => event.type === 'buff' && event.kind === 'might');
  const base = run([]);
  const boon = run([TRAIT.ALTRUISTIC_ASPECT]);
  assert.equal(boon.length, base.length + 1);
  assert.equal(boon.at(-1).stacks, 3);
  assert.equal(boon.at(-1).duration, 10);
  assert.deepEqual(run([TRAIT.ALTRUISTIC_ASPECT], true), run([], true));
});

test('Ignite retains its final burning tier until the inactivity window expires', () => {
  // Exercise the familiar state transition independently of weapon recharge and rotation timing.
  const state = evokerState.create();
  const skill = elementalistCatalog.skillsById.get(76643);
  const context = { helpers: elementalistCatalog, profession: { specialization: { kind: 'Evoker', state } } };
  for (const [start, duration] of [
    [0, 2],
    [1, 0.5],
    [2, 1],
    [3, 1.5],
    [4, 1.5],
    [18, 1.5],
    [33, 2]
  ]) {
    const cast = {
      skill: { ...skill, effects: [{ type: 'condition', condition: 'Burning', duration: 99 }] },
      start,
      id: 'ignite'
    };
    const effects = acceptIgniteEffects(context, cast, cast.skill.effects);
    assert.equal(effects[0].duration, duration);
  }
});

// Queue impacts out of order; only an accepted live strike may spend an active grant.
function enchantments({ hits, grants, timeline = [] }) {
  return runElementalist(
    [{ type: 'wait', durationMs: 2000 }, '__combat_start', { type: 'wait', durationMs: 20000 }],
    { specialization: 'Evoker', evokerElement: 'Air' },
    {
      initialize: (r) => {
        for (const [at, fields = {}] of hits)
          r.effects.emit(
            elementalistStrikeRequest(r, {
              at,
              sourceId: 42,
              skillId: 42,
              skillName: 'Fixture',
              actorType: 'player',
              coefficient: 1,
              skillWeapon: 'Unequipped',
              ...fields
            })
          );
      },
      timeline: [
        ...grants.map(([at, charges, duration]) => ({
          at,
          priority: -30,
          run: (r) =>
            grantElectricEnchantments(r, {
              at,
              stacks: charges,
              duration,
              skill: { id: 42, name: 'Fixture' },
              procType: 'skill'
            })
        })),
        ...timeline
      ]
    }
  );
}

const enchantedHits = (result) =>
  result.resolvedEvents.filter((e) => e.type === 'damage' && e.skillName === 'Electric Enchantment');

// Triggered enchantments can copy an orb skill identity without inheriting its activation or cancellation owner.
test('Electric Enchantment accepts an orb-attributed hit without an activation ID', () => {
  const result = enchantments({
    hits: [[3, { sourceId: ID.FLAME_WHEEL, skillId: ID.FLAME_WHEEL }]],
    grants: [[2.5, 1, 6]]
  });
  assert.deepEqual(result.warnings, []);
  assert.ok(enchantedHits(result).length > 0);
  assert.ok(result.events.some((event) => event.type === 'condition' && event.skillName === 'Electric Enchantment'));
});

test('Electric Enchantment consumes accepted post-grant hits chronologically and only once', () => {
  const result = enchantments({
    hits: [
      [5],
      [4.04],
      [3],
      [2.5],
      [1],
      [3, { actorType: 'effect' }],
      [3, { coefficient: 0 }],
      [3, { offTarget: true }]
    ],
    grants: [[3, 2, 6]]
  });
  assert.deepEqual(
    enchantedHits(result).map((e) => e.at),
    [3, 4.04]
  );
  assert.equal(
    evokerState.from(observedRuntime(result).profession).electricEnchantmentGrants.reduce((sum, g) => sum + g.count, 0),
    0
  );
});

test('Electric Enchantment includes its deadline for queued strikes and expires afterward', () => {
  for (const at of [2.5, 3, 8.999999, 9, 10]) {
    const result = enchantments({ hits: [[at]], grants: [[3, 1, 6]] });
    assert.equal(enchantedHits(result).length, at >= 3 && at <= 9 ? 1 : 0);
  }
});

test('Electric Enchantment keeps overlapping grants independent of future queued hits', () => {
  const result = enchantments({
    hits: [[20], [8], [9.04], [13]],
    grants: [
      [3, 2, 6],
      [7, 2, 6]
    ],
    timeline: [
      {
        at: 8.001,
        run: (r) =>
          assert.deepEqual(
            activeBatches(evokerState.from(r.profession).electricEnchantmentGrants, r.time, {
              order: 'earliest-expiry'
            }).map((g) => g.count),
            [2, 1]
          )
      },
      {
        at: 9.041,
        run: (r) =>
          assert.deepEqual(
            activeBatches(evokerState.from(r.profession).electricEnchantmentGrants, r.time, {
              order: 'earliest-expiry'
            }).map((g) => g.count),
            []
          )
      }
    ]
  });
  assert.deepEqual(
    enchantedHits(result).map((e) => e.at),
    [8, 9.04]
  );
});

test('Electric Enchantment cannot spend a grant that has not arrived', () => {
  const result = enchantments({
    hits: [[7.04], [6]],
    grants: [
      [3, 1, 20],
      [7, 1, 1]
    ]
  });
  assert.deepEqual(
    enchantedHits(result).map((e) => e.at),
    [6, 7.04]
  );
});

test('Electric Enchantment spends the newest grant even when the older grant expires sooner', () => {
  enchantments({
    hits: [[5]],
    grants: [
      [3, 1, 6],
      [4, 1, 10]
    ],
    timeline: [
      {
        at: 5.001,
        run: (r) =>
          assert.deepEqual(
            evokerState.from(r.profession).electricEnchantmentGrants.map((g) => [g.expiresAt, g.count]),
            [[9, 1]]
          )
      }
    ]
  });
});

test('Familiar and meditation enchantments cannot enhance a strike after their idle expiry', () => {
  // Minimal native casts verify charge grants and expiry through strike eligibility.
  for (const [skill, duration] of [
    ['Ignite', 6],
    ["Hare's Agility", 10]
  ]) {
    for (const wait of [duration - 1, duration + 1]) {
      const result = runNative({
        lines: [['Fire'], ['Air'], ['Evoker']],
        rotation: [skill, wait * 1000, 'Fire Strike'],
        startAttunement: 'Fire',
        weapons: ['Sword', 'Dagger'],
        evokerElement: 'Fire',
        selectedSkillIds: { Heal: 76634, Utility1: 77038, Utility2: 5542, Utility3: 5638, Elite: 76841 }
      });
      assert.deepEqual(result.warnings, []);
      const attack = result.events.find((event) => event.type === 'damage' && event.skillName === 'Fire Strike');
      assert.equal(
        enchantedHits(result).some((event) => event.at === attack.at),
        wait < duration,
        `${skill}: late strike`
      );
    }
  }
});

test('Elemental Balance reports the same patched duration used for its active window', () => {
  // Two qualifying entries arm the trait; its marker must explain the effective balance profile.
  const state = evokerState.create({ evokerElement: 'Fire' });
  const events = [];
  const context = {
    helpers: applyBalanceProfilePatch(elementalistCatalog, {
      balanceProfiles: { [TRAIT.ELEMENTAL_BALANCE]: { fields: { duration: { from: 5, to: 8 } } } }
    }),
    traits: new Set([TRAIT.ELEMENTAL_BALANCE]),
    profession: { specialization: { kind: 'Evoker', state } },
    effects: captureEffectEmissions({
      submit: (event) => events.push(event),
      announce: (request) => events.push({ ...request.announcement, type: 'proc' })
    }).effects
  };
  bindTriggerPoints(context, elementalistProfession, { specialization: 'Evoker' });
  for (const at of [1, 2]) {
    context.fireTrigger(evokerEntryObserved, {
      transition: { kind: 'reentry', at, to: 'Fire', source: 'Test entry', sourceId: 'test-entry' },
      cause: { type: 'elementalist.attunement-enter', at, sourceId: 'test-entry', actorType: 'player' }
    });
  }

  assert.equal(state.elementalBalanceUntil, 10);
  assert.equal(events.find((event) => event.name === 'Elemental Balance').detail, 'CDR armed (8s)');
});

test('Evoker mechanics execute through native hooks', () => {
  const result = runNative({
    lines: [['Fire'], ['Air'], ['Evoker']],
    rotation: ['Lightning Blitz', 4000, 'Lightning Javelin', 1500, 'Lightning Javelin', 1500, 'Lightning Javelin'],
    startAttunement: 'Air',
    weapons: ['Spear', ''],
    evokerElement: 'Air',
    initialEvokerCharges: 6,
    initialEvokerEmpowered: 3
  });

  assert.equal(result.planningState.profession[STATE.FAMILIAR_CHARGES].maximum, 6);
  assert.equal(result.planningState.profession[STATE.EMPOWERED_CHARGES].value, 0);
  assert.ok(
    result.resolvedEvents.filter((event) => event.type === 'damage' && event.skillName === 'Electric Enchantment')
      .length > 0
  );
  assert.equal(
    result.procSteps.some((step) => step.skill === 'Electric Enchantment'),
    true
  );
});

test('Evoker weapon skills build familiar charges', () => {
  const result = runNative({
    lines: [['Fire'], ['Air'], ['Evoker']],
    rotation: ['Flame Uprising'],
    startAttunement: 'Fire',
    weapons: ['Sword', 'Dagger'],
    evokerElement: 'Fire',
    initialEvokerCharges: 0
  });
  const charge = result.events.find(
    (event) => event.type === 'resource' && event.kind === 'evoker-charges' && event.source === 'Flame Uprising'
  );

  assert.ok(charge);
  assert.equal(charge.change, 2);
  assert.equal(result.planningState.profession[STATE.FAMILIAR_CHARGES].value, 2);
});

test('Fire-specialized Evoker gives Sunspot and Flame Expulsion independent cooldowns', () => {
  const simulate = (evokerElement) =>
    runNative({
      lines: [
        ['Fire', '1-1-2'],
        ['Earth', '2-1-2'],
        ['Evoker', '1-1-1']
      ],
      rotation: [
        'Raging Ricochet',
        'Earth Attunement',
        'Fire Attunement',
        'Water Attunement',
        'Fire Attunement',
        'Air Attunement',
        // Observe the last delayed explosion without changing any proc's ICD.
        1000
      ],
      startAttunement: 'Fire',
      weapons: ['Pistol', 'Dagger'],
      evokerElement
    });
  const attempts = (result, direction) =>
    result.events.filter(
      (event) =>
        event.type === 'elementalist.attunement' &&
        (direction === 'enter' ? event.to === 'Fire' : event.from === 'Fire')
    );
  const procs = (result, skillName) =>
    result.events.filter((event) => event.type === 'damage' && event.skillName === skillName);
  const fire = simulate('Fire');
  const fireEntries = attempts(fire, 'enter');
  const fireExits = attempts(fire, 'exit');

  const cooldown = elementalistCatalog.balanceProfilesById.get(TRAIT.EVOCATION).internalCooldown;

  assert.deepEqual(fire.warnings, []);
  assert.equal(fireEntries.length, 2);
  assert.equal(fireExits.length, 3);
  assert.ok(fireEntries.at(-1).at - fireEntries[0].at < cooldown);
  assert.ok(fireExits.at(-1).at - fireExits[0].at < cooldown);
  assert.equal(procs(fire, 'Sunspot').length, 1);
  assert.equal(procs(fire, 'Flame Expulsion').length, 1);
  // Independent timers allow the first Sunspot while Flame Expulsion is already cooling down.
  assert.ok(procs(fire, 'Sunspot')[0].at - procs(fire, 'Flame Expulsion')[0].at < cooldown);

  const nonFire = simulate('Water');

  assert.equal(procs(nonFire, 'Sunspot').length, attempts(nonFire, 'enter').length);
  assert.equal(procs(nonFire, 'Flame Expulsion').length, attempts(nonFire, 'exit').length);
});

test('Air-specialized Evoker leaves Electric Discharge without an internal cooldown', () => {
  const result = runNative({
    lines: [['Fire'], ['Air'], ['Evoker']],
    rotation: [
      'Raging Ricochet',
      'Earth Attunement',
      'Air Attunement',
      'Water Attunement',
      'Air Attunement',
      'Fire Attunement'
    ],
    startAttunement: 'Fire',
    weapons: ['Pistol', 'Dagger'],
    evokerElement: 'Air'
  });
  const entries = result.events.filter((event) => event.type === 'elementalist.attunement' && event.to === 'Air');
  const discharges = result.events.filter(
    (event) => event.type === 'damage' && event.skillName === 'Electric Discharge'
  );

  const cooldown = elementalistCatalog.balanceProfilesById.get(TRAIT.EVOCATION).internalCooldown;

  assert.deepEqual(result.warnings, []);
  assert.equal(entries.length, 2);
  assert.ok(entries.at(-1).at - entries[0].at < cooldown);
  assert.equal(discharges.length, entries.length);
});

test('Earth-specialized Evoker gives Earthen Blast and Rock Solid independent cooldowns', () => {
  const simulate = (evokerElement) =>
    runNative({
      lines: [['Earth', '1-2-2'], ['Air'], ['Evoker']],
      rotation: [
        'Raging Ricochet',
        'Air Attunement',
        'Earth Attunement',
        'Water Attunement',
        'Earth Attunement',
        'Fire Attunement'
      ],
      startAttunement: 'Fire',
      weapons: ['Pistol', 'Dagger'],
      evokerElement
    });
  const earthEntries = (result) =>
    result.events.filter((event) => event.type === 'elementalist.attunement' && event.to === 'Earth');
  const earthenBlasts = (result) =>
    result.events.filter((event) => event.type === 'damage' && event.skillName === 'Earthen Blast');
  const rockSolid = (result) =>
    result.events.filter((event) => event.type === 'buff' && event.sourceId === TRAIT.ROCK_SOLID);
  const earth = simulate('Earth');
  const entries = earthEntries(earth);

  const cooldown = elementalistCatalog.balanceProfilesById.get(TRAIT.EVOCATION).internalCooldown;

  assert.deepEqual(earth.warnings, []);
  assert.equal(entries.length, 2);
  assert.ok(entries.at(-1).at - entries[0].at < cooldown);
  assert.equal(earthenBlasts(earth).length, 1);
  assert.equal(rockSolid(earth).length, 1);

  const nonEarth = simulate('Water');

  assert.equal(earthenBlasts(nonEarth).length, earthEntries(nonEarth).length);
  assert.equal(rockSolid(nonEarth).length, earthEntries(nonEarth).length);
});

test('Specialized Elements familiar casts reduce active weapon recharge', () => {
  const simulate = (traits, alacrity) =>
    runNative({
      lines: [['Fire'], ['Air'], ['Evoker', traits]],
      rotation: ['Flame Uprising', 'Ignite'],
      startAttunement: 'Fire',
      weapons: ['Sword', 'Dagger'],
      evokerElement: 'Fire',
      assumptions: { ...elementalistProfession.createBuildDefaults().assumptions, alacrity }
    });

  for (const alacrity of [false, true]) {
    const baseline = simulate('1-1-1', alacrity);
    const specialized = simulate('1-1-3', alacrity);
    const weaponSkill = elementalistCatalog.skillsById.get(45313);
    const reduction = (gw2BaseRecharge(weaponSkill) * 1000 * 0.1) / GW2_ALACRITY_RECHARGE_RATE;

    assert.deepEqual(baseline.warnings, []);
    assert.deepEqual(specialized.warnings, []);
    assert.ok(
      Math.abs(
        baseline.planningState.cooldownsBySkillId[45313].readyAtMs -
          specialized.planningState.cooldownsBySkillId[45313].readyAtMs -
          reduction
      ) < 1e-6
    );
  }
});

test('Evoker can cast a basic familiar after configured start charges fill', () => {
  const result = runNative({
    lines: [['Fire'], ['Air'], ['Evoker']],
    rotation: ['Flame Uprising', 'Ignite'],
    startAttunement: 'Fire',
    weapons: ['Sword', 'Dagger'],
    evokerElement: 'Fire',
    initialEvokerCharges: 4
  });

  assert.deepEqual(result.warnings, []);
  assert.equal(
    result.events.some((event) => event.type === 'action' && event.skillName === 'Ignite'),
    true
  );
  assert.equal(result.planningState.profession[STATE.FAMILIAR_CHARGES].value, 0);
  assert.equal(result.planningState.profession[STATE.EMPOWERED_CHARGES].value, 1);
});

test('Evoker preserves off-attunement recharge while waiting for a swap', () => {
  const result = runNative({
    lines: [['Fire'], ['Air'], ['Evoker']],
    rotation: [
      'Shattering Stone',
      'Water Attunement',
      'Frigid Flurry',
      'Air Attunement',
      'Dazing Discharge',
      'Fire Attunement'
    ],
    startAttunement: 'Earth',
    weapons: ['Pistol', 'Dagger'],
    evokerElement: 'Earth'
  });
  const dazing = result.events.find((event) => event.type === 'action' && event.skillName === 'Dazing Discharge');
  const fire = result.events.find((event) => event.type === 'action' && event.skillName === 'Fire Attunement');

  assert.deepEqual(result.warnings, []);
  const air = result.events.find((event) => event.type === 'elementalist.attunement' && event.to === 'Air');
  assert.ok(fire.at >= dazing.endsAt);
  assert.equal(fire.at, Math.ceil((air.at + 1.5 / 1.25) * 25) / 25);
});

test('Evoker concurrent actions wait for an active familiar cast', () => {
  const earthAttunement = elementalistCatalog.skillsById.get(5495);
  const result = runNative({
    lines: [['Fire'], ['Air'], ['Evoker']],
    rotation: ['Lightning Blitz', { type: 'cast', skillId: earthAttunement.id, concurrentOffsetMs: 100 }],
    startAttunement: 'Air',
    evokerElement: 'Air',
    initialEvokerEmpowered: 3
  });
  const familiar = result.events.find((event) => event.type === 'action' && event.skillName === 'Lightning Blitz');
  const attunement = result.events.find((event) => event.type === 'action' && event.skillName === 'Earth Attunement');

  assert.deepEqual(result.warnings, []);
  assert.ok(attunement.at >= familiar.endsAt);
});

test('Evoker does not award a completed parent charge grant twice', () => {
  const calcify = elementalistCatalog.skillsById.get(77226);
  const result = runNative({
    lines: [['Fire'], ['Air'], ['Evoker']],
    rotation: ['Shatterstone', { type: 'cast', skillId: calcify.id, concurrentOffsetMs: 560 }],
    startAttunement: 'Water',
    weapons: ['Scepter', 'Dagger'],
    evokerElement: 'Earth',
    initialEvokerCharges: 6
  });

  assert.deepEqual(result.warnings, []);
  assert.equal(result.planningState.profession[STATE.FAMILIAR_CHARGES].value, 0);
  assert.equal(result.planningState.profession[STATE.EMPOWERED_CHARGES].value, 1);
});

test('Evoker spends a completed Rejuvenate refill only once', () => {
  const calcify = elementalistCatalog.skillsById.get(77226);
  const result = runNative({
    lines: [['Fire'], ['Air'], ['Evoker']],
    rotation: ['Rejuvenate', { type: 'cast', skillId: calcify.id, concurrentOffsetMs: 800 }],
    evokerElement: 'Earth',
    initialEvokerCharges: 0,
    selectedSkillIds: { Heal: 76634, Utility1: 76711, Utility2: 5542, Utility3: 5638, Elite: 76841 }
  });

  assert.deepEqual(result.warnings, []);
  assert.equal(result.planningState.profession[STATE.FAMILIAR_CHARGES].value, 0);
  assert.equal(result.planningState.profession[STATE.EMPOWERED_CHARGES].value, 1);
});

test('Evoker queues early familiar inputs only when pending charges can make them available', () => {
  // A pending resource grant can unblock the input; existing charges still permit a real overlap.
  for (const initialEvokerCharges of [3, 4, 6]) {
    const result = runNative({
      lines: [['Fire'], ['Air'], ['Evoker']],
      rotation: ['Sand Squall', { type: 'cast', skillId: 77226, concurrentOffsetMs: 100 }],
      startAttunement: 'Earth',
      weapons: ['Pistol', 'Warhorn'],
      evokerElement: 'Earth',
      initialEvokerCharges
    });
    const parent = result.events.find((event) => event.type === 'action' && event.skillName === 'Sand Squall');
    const familiar = result.events.find((event) => event.type === 'action' && event.skillName === 'Calcify');

    if (initialEvokerCharges === 3) {
      assert.equal(familiar, undefined);
      assert.match(result.warnings.map(({ message }) => message).join('\n'), /requires 6 charges/);
    } else {
      assert.deepEqual(result.warnings, []);

      if (initialEvokerCharges === 4) {
        assert.equal(familiar.at, parent.endsAt);
        assert.equal(result.planningState.profession[STATE.FAMILIAR_CHARGES].value, 0);
      } else {
        assert.ok(familiar.at < parent.endsAt);
        assert.equal(result.planningState.profession[STATE.FAMILIAR_CHARGES].value, 2);
      }
    }
  }
});

test('Elemental Procession uses familiar weapon strength and lets Buoyant Deluge trigger Lightning Rod', () => {
  const result = runNative({
    lines: [['Fire'], ['Air', '1-1-3'], ['Evoker']],
    rotation: ['Elemental Procession', 4000],
    evokerElement: 'Earth',
    selectedSkillIds: { Heal: 76634, Utility1: 76711, Utility2: 5542, Utility3: 5638, Elite: 76841 }
  });
  const processionStrikes = result.resolvedEvents.filter(
    (event) => event.type === 'damage' && event.triggeredBy === 'Elemental Procession'
  );
  const otterControl = result.events.find((event) => event.type === 'control' && event.skillName === 'Buoyant Deluge');

  assert.deepEqual(result.warnings, []);
  assert.ok(processionStrikes.length > 0);
  assert.ok(processionStrikes.every((event) => event.weaponStrengthProfileId === 'summon.weapon-type-1'));
  assert.ok(otterControl);
  assert.equal(
    result.resolvedEvents.filter(
      (event) => event.type === 'damage' && event.skillName === 'Lightning Rod' && event.at === otterControl.at
    ).length,
    1
  );
});

test('Elemental Procession blasts an existing field before the otter supplies one for a later blast', () => {
  // Let Ring of Fire expire between the two blasts so each combo must select a different field.
  const result = runElementalist(
    [
      { type: 'cast', skillId: ID.RING_OF_FIRE },
      { type: 'cast', skillId: ID.ELEMENTAL_PROCESSION },
      { type: 'wait', durationMs: 4600 },
      { type: 'cast', skillId: ID.ARCANE_WAVE },
      { type: 'wait', durationMs: 2000 }
    ],
    {
      specialization: 'Evoker',
      primaryWeapon: 'Dagger',
      secondaryWeapon: 'Dagger',
      startAttunement: 'Fire',
      selectedSkillIds: [ID.ELEMENTAL_PROCESSION, ID.ARCANE_WAVE],
      selectedTraitIds: []
    }
  );
  assert.deepEqual(result.warnings, []);
  const combos = result.events.filter((event) => event.type === 'combo');
  const water = result.events.find((event) => event.type === 'combo_field' && event.skillId === ID.BUOYANT_DELUGE);
  const impact = result.events.find((event) => event.type === 'control' && event.skillId === ID.BUOYANT_DELUGE);
  assert.deepEqual(
    combos.map((event) => [event.skillId, event.finisherType, event.fieldType, event.fieldSourceId]),
    [
      [ID.SEISMIC_IMPACT, 'Blast', 'Fire', ID.RING_OF_FIRE],
      [ID.ARCANE_WAVE, 'Blast', 'Water', ID.BUOYANT_DELUGE]
    ]
  );
  assert.equal(water.at, impact.at);
  assert.ok(combos[0].at < water.at);
  assert.equal(combos[0].activationId, water.activationId);
});

test('Buoyant Deluge only supplies a field for blasts after the water ball lands', () => {
  // The first Arcane Wave lands during flight. The second can use the field even after the command has ended.
  const result = runElementalist(
    [
      { type: 'cast', skillId: ID.BUOYANT_DELUGE },
      { type: 'cast', skillId: ID.ARCANE_WAVE },
      { type: 'wait', durationMs: 2700 },
      { type: 'cast', skillId: ID.ARCANE_WAVE },
      { type: 'wait', durationMs: 2000 }
    ],
    {
      specialization: 'Evoker',
      evokerElement: 'Water',
      initialEvokerEmpowered: 3,
      selectedSkillIds: [ID.ARCANE_WAVE],
      selectedTraitIds: []
    }
  );
  assert.deepEqual(result.warnings, []);
  const blasts = result.events.filter((event) => event.type === 'combo_finisher' && event.skillId === ID.ARCANE_WAVE);
  const water = result.events.find((event) => event.type === 'combo_field' && event.skillId === ID.BUOYANT_DELUGE);
  assert.deepEqual(
    blasts.map((event) => event.fieldId),
    [null, water.fieldId]
  );
});

test('Evasive Arcana does not grant Evoker familiar charges', () => {
  const result = runNative({
    lines: [['Fire'], ['Arcane', '1-1-1'], ['Evoker']],
    rotation: ['Dodge', 1000],
    startAttunement: 'Fire',
    evokerElement: 'Fire',
    initialEvokerCharges: 0
  });

  assert.equal(
    result.resolvedEvents.some((event) => event.type === 'damage' && event.skillName === 'Flame Burst (trait)'),
    true
  );
  assert.equal(result.planningState.profession[STATE.FAMILIAR_CHARGES].value, 0);
});

test('Evoker familiar grants enchant only hits at or after the grant', () => {
  const result = runNative({
    lines: [['Fire'], ['Air'], ['Evoker']],
    rotation: ['Charged Strike', 'Polaric Slash', 'Zap', 2000, 'Call Lightning', 1000],
    startAttunement: 'Air',
    weapons: ['Sword', 'Dagger'],
    evokerElement: 'Air',
    initialEvokerCharges: 6
  });
  const enchantments = result.resolvedEvents.filter(
    (event) => event.type === 'damage' && event.skillName === 'Electric Enchantment'
  );
  const grant = result.events.find(
    (event) => event.type === 'proc' && event.name === 'Electric Enchantment' && event.detail?.startsWith('+')
  );

  assert.deepEqual(result.warnings, []);
  assert.ok(grant);
  assert.ok(enchantments.length > 0);
  assert.ok(enchantments.every((event) => event.at >= grant.at));
});

test("Hare's Agility cannot spend new charges on pre-grant strikes", () => {
  // A late meditation cannot change earlier damage or spend charges against combat history.
  const result = runNative({
    lines: [['Fire'], ['Air'], ['Evoker']],
    rotation: ['Fire Strike', 5000, "Hare's Agility"],
    startAttunement: 'Fire',
    weapons: ['Sword', 'Dagger'],
    evokerElement: 'Fire',
    selectedSkillIds: { Heal: 76634, Utility1: 77038, Utility2: 5542, Utility3: 5638, Elite: 76841 }
  });

  assert.deepEqual(result.warnings, []);
  const grant = result.events.find(
    (event) => event.type === 'proc' && event.source === 'Electric Enchantment' && event.detail?.startsWith('+')
  );
  const enchantments = result.resolvedEvents.filter(
    (event) => ['damage', 'condition'].includes(event.type) && event.skillName === 'Electric Enchantment'
  );
  assert.ok(grant);
  assert.ok(enchantments.length > 0);
  assert.ok(enchantments.every((event) => event.at >= grant.at));
});

test('Specialized Elements forces and locks the selected attunement', () => {
  const result = runNative({
    lines: [['Fire'], ['Air'], ['Evoker', '1-1-3']],
    rotation: ['Fire Attunement'],
    startAttunement: 'Fire',
    evokerElement: 'Air'
  });

  assert.equal(result.planningState.profession[STATE.PRIMARY_ATTUNEMENT], 'Air');
  assert.equal(result.planningState.profession[STATE.FAMILIAR_CHARGES].maximum, 6);
  assert.equal(
    result.events.some((event) => event.type === 'elementalist.attunement'),
    false
  );
  assert.equal(
    result.warnings.some(({ message: warning }) =>
      String(warning).includes('attunement swapping is disabled by Specialized Elements')
    ),
    true
  );
});

test('Familiar Prowess retains its applied window and patched Focus scaling after selection ends', () => {
  // Buff lifetime owns eligibility; the cached runtime still checks Focus against each current build.
  const family = patchTraitProfession(elementalistProfession, {
    balanceProfiles: {
      [TRAIT.FAMILIARS_PROWESS]: { fields: { damageIncrease: 0.2 } },
      [TRAIT.FAMILIARS_FOCUS]: { fields: { damageIncrease: 0.3 } }
    }
  });
  const runtime = family.runtimeFor({ specialization: 'Evoker', patchId: 's4-preview' });
  const context = {
    time: 1,
    catalog: runtime.catalog,
    event: { actorType: 'player' },
    config: { evokerElement: 'Air', selectedTraitIds: [] },
    runtime: {
      liveEffects: createTestLiveEffects([
        ['familiars-prowess', [{ resolvedAudience: { includesSelf: true }, at: 0, expiresAt: 2, stacks: 1 }]]
      ])
    }
  };
  assert.equal(runtime.calculations.modifyStrikeDamage(context, 100), 120);
  assert.equal(
    runtime.calculations.modifyStrikeDamage(
      { ...context, config: { ...context.config, selectedTraitIds: [TRAIT.FAMILIARS_FOCUS] } },
      100
    ),
    130
  );
  assert.equal(runtime.calculations.modifyStrikeDamage({ ...context, time: 2.000001 }, 100), 100);
});

test('Familiar Focus replaces the shared Prowess bonus only while selected and the buff is active', () => {
  // The reference entry must not apply Focus twice or change buff eligibility, including patched tuning.
  for (const [prowess, focusStrike, focusCondition] of [
    [0.05, 0.12, 0.1],
    [0.2, 0.3, 0.4]
  ]) {
    const family = patchTraitProfession(elementalistProfession, {
      balanceProfiles: {
        [TRAIT.FAMILIARS_PROWESS]: { fields: { damageIncrease: prowess, conditionDamageIncrease: prowess } },
        [TRAIT.FAMILIARS_FOCUS]: { fields: { damageIncrease: focusStrike, conditionDamageIncrease: focusCondition } }
      }
    });
    const runtime = family.runtimeFor({ specialization: 'Evoker', patchId: 's4-preview' });
    for (const [element, method, bonus] of [
      ['Air', 'modifyStrikeDamage', focusStrike],
      ['Fire', 'modifyConditionDamage', focusCondition]
    ]) {
      for (const selected of [false, true]) {
        for (const time of [1, 2.000001]) {
          const damageContributors = [];
          const context = {
            time,
            catalog: runtime.catalog,
            event: { actorType: 'player' },
            config: { evokerElement: element, selectedTraitIds: selected ? [TRAIT.FAMILIARS_FOCUS] : [] },
            runtime: {
              liveEffects: createTestLiveEffects([
                ['familiars-prowess', [{ resolvedAudience: { includesSelf: true }, at: 0, expiresAt: 2, stacks: 1 }]]
              ])
            },
            damageContributors
          };
          assert.equal(
            runtime.calculations[method](context, 100),
            100 * (1 + (time < 2 ? (selected ? bonus : prowess) : 0))
          );
          assert.deepEqual(
            damageContributors.map(({ label, bucket, value }) => ({ label, bucket, value })),
            time < 2 ? [{ label: "Familiar's Prowess", bucket: 'additive', value: selected ? bonus : prowess }] : []
          );
          const otherMethod = element === 'Air' ? 'modifyConditionDamage' : 'modifyStrikeDamage';
          const otherContributors = [];
          assert.equal(
            runtime.calculations[otherMethod]({ ...context, damageContributors: otherContributors }, 100),
            100
          );
          assert.deepEqual(otherContributors, []);
        }
      }
    }
  }
});
