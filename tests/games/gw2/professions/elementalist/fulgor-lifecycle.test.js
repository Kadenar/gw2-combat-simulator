/** Synthetic impacts exercise debuff ownership and duration conservation without pinning the native hit schedule. */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ELEMENTALIST_SKILL_IDS as ID,
  ELEMENTALIST_TRAIT_IDS as TRAIT
} from '#gw2/professions/elementalist/data/ids.js';
import { withSkill } from '#tests/helpers/catalog-overrides.js';
import { runElementalist } from '#tests/helpers/elementalist-simulation.js';
import { observedRuntime } from '#tests/helpers/observed-runtime.js';

const cast = (offTarget = false) => ({ type: 'cast', skillId: ID.FULGOR, offTarget });
const wait = (durationMs) => ({ type: 'wait', durationMs });
const dots = (result) => result.resolvedEvents.filter((event) => event.damageBreakdownName === 'Fulgor (DoT)');
const total = (result) => dots(result).reduce((sum, event) => sum + event.damage, 0);
const strikes = (result) =>
  result.resolvedEvents.filter(
    (event) =>
      event.type === 'damage' && event.skillId === ID.FULGOR && !event.metadata?.elementalistFulgorDamageOverTime
  );
const SEETHE_FACTOR = 1.5;
const armSeethe = (runtime) => {
  runtime.profession.core.spearNextDamageBonus = true;
};

function run(rotation, { removed = false, duration = 1.2, scaling = 0, ticks, config = {}, ...options } = {}) {
  return runElementalist(
    rotation,
    { specialization: 'Core', primaryWeapon: 'Spear', startAttunement: 'Air', selectedTraitIds: [], ...config },
    {
      ...options,
      catalog(catalog) {
        catalog = withSkill(catalog, ID.SEETHE, { nextSkillDamageMultiplier: SEETHE_FACTOR });
        const source = catalog.skillsById.get(ID.FULGOR).effects.find((effect) => effect.type === 'strike');
        const reaction = source.reactions[0];
        return withSkill(catalog, ID.FULGOR, {
          cooldown: 0,
          castTimeMs: 0,
          effects: [
            {
              type: 'strike',
              ...(ticks ? { ticks } : { coefficient: 0.1 }),
              reactions: removed
                ? []
                : [
                    {
                      ...reaction,
                      do: [
                        {
                          ...reaction.do[0],
                          amount: duration,
                          effects: [
                            {
                              type: 'strike',
                              name: 'Fulgor',
                              damageBreakdownName: 'Fulgor (DoT)',
                              coefficient: 0,
                              flatStrikeBase: 100,
                              flatStrikePowerCoeff: scaling,
                              canCrit: false
                            }
                          ]
                        }
                      ]
                    },
                    { ...source.reactions[1], do: [{ ...source.reactions[1].do[0], amount: 2.4 }] }
                  ]
            }
          ]
        });
      }
    }
  );
}

test('Fulgor requires an accepted impact and preserves existing damage through missed recasts', () => {
  const baseline = run([cast(), wait(4000)]);
  const missed = run([cast(), wait(500), cast(true), wait(3500)]);
  const missOnly = run([cast(true), wait(4000)]);
  const removed = run([cast(), wait(4000)], { removed: true });
  for (const result of [baseline, missed, missOnly, removed]) assert.deepEqual(result.warnings, []);
  assert.equal(total(baseline), 120);
  assert.deepEqual(
    dots(missed).map(({ at, damage }) => [at, damage]),
    dots(baseline).map(({ at, damage }) => [at, damage])
  );
  assert.equal(total(missOnly), 0);
  assert.equal(total(removed), 0);
  assert.equal(observedRuntime(missed).profession.core.fulgor, null);
});

test('Fulgor recasts add duration without increasing its rate or restarting the payout clock', () => {
  const baseline = run([cast(), wait(4000)]);
  const extended = run([cast(), wait(500), cast(), wait(3500)]);
  assert.deepEqual(extended.warnings, []);
  assert.equal(total(extended), 240);
  assert.equal(dots(extended)[0].at, dots(baseline)[0].at);
  const payouts = new Map();
  for (const event of dots(extended)) payouts.set(event.at, (payouts.get(event.at) ?? 0) + event.damage);
  assert.ok([...payouts.values()].every((damage) => damage <= 100));
  assert.equal(payouts.size, dots(extended).length);
  assert.ok(dots(extended).every((event) => event.activationId === dots(extended)[0].activationId));
});

test('Fulgor expiry retains fractional damage until payout and conserves duration across clock phases', () => {
  for (const conditionTickOffsetMs of [0, 200, 600]) {
    let pendingTail;
    const result = run([cast(), wait(4000)], {
      config: { conditionTickOffsetMs },
      probes: [
        [
          1.3,
          (runtime) => {
            pendingTail = structuredClone(runtime.profession.core.fulgor);
          }
        ]
      ]
    });
    assert.deepEqual(result.warnings, []);
    assert.equal(total(result), 120);
    assert.ok(pendingTail.unpaidSeconds > 0);
    assert.ok(dots(result).some((event) => event.at > 1.2));
    assert.equal(observedRuntime(result).profession.core.fulgor, null);
  }
});

test('Fulgor reapplication at expiry and after a gap preserves earned tails without filling inactive time', () => {
  for (const gap of [1200, 1500, 2500]) {
    const result = run([cast(), wait(gap), cast(), wait(4000)]);
    assert.deepEqual(result.warnings, []);
    assert.equal(total(result), 240);
    assert.equal(observedRuntime(result).profession.core.fulgor, null);
  }
});

test('Fulgor debuff damage ignores critical and control empowerments', () => {
  const result = run([cast(), wait(4000)], {
    initialize(runtime) {
      Object.assign(runtime.profession.core, {
        spearNextGuaranteedCritical: true,
        spearNextControlHit: true
      });
    }
  });
  assert.deepEqual(result.warnings, []);
  assert.equal(total(result), 120);
  assert.ok(
    dots(result).every(
      (event) => event.canCrit === false && event.critEligible === false && event.ownerActorType === 'player'
    )
  );
  assert.deepEqual(observedRuntime(result).profession.core.spearFollowups, {});
});

test('Seethe empowers Fulgor payouts without changing strikes and a later cast clears the window', () => {
  const rotation = [cast(), wait(500), cast(), wait(4000)];
  const baseline = run(rotation);
  const empowered = run(rotation, { initialize: armSeethe });
  const single = run([cast(), wait(4000)], { initialize: armSeethe });
  assert.deepEqual(empowered.warnings, []);
  assert.deepEqual(single.warnings, []);
  assert.equal(total(single), 120 * SEETHE_FACTOR);
  assert.deepEqual(
    strikes(empowered).map((event) => event.damage),
    strikes(baseline).map((event) => event.damage)
  );
  // The second impact clears empowerment before payout, including duration earned by the first cast.
  assert.deepEqual(
    dots(empowered).map((event) => event.damage),
    dots(baseline).map((event) => event.damage)
  );
  assert.equal(observedRuntime(empowered).profession.core.fulgorSeethe, null);
});

test('missed recasts preserve the payout window and delayed hits open it after cast bookkeeping ends', () => {
  const single = run([cast(), wait(4000)], { initialize: armSeethe });
  const missed = run([cast(), wait(500), cast(true), wait(4000)], { initialize: armSeethe });
  const delayed = run([{ ...cast(), impactDelayMs: 2000 }, wait(5000)], {
    initialize: armSeethe,
    probes: [
      [
        1,
        (runtime) => {
          assert.deepEqual(runtime.profession.core.spearFollowups, {});
          assert.equal(runtime.profession.core.fulgorSeethe, null);
        }
      ]
    ]
  });
  for (const result of [missed, delayed]) {
    assert.deepEqual(result.warnings, []);
    assert.equal(total(result), total(single));
  }
});

test('the payout window expires independently of debuff duration and later hits cannot refresh it', () => {
  const options = { duration: 1.2, ticks: [0, 400, 800].map((atMs) => ({ atMs, coefficient: 0.1 })) };
  const baseline = run([cast(), wait(5000)], options);
  const empowered = run([cast(), wait(5000)], { ...options, initialize: armSeethe });
  assert.deepEqual(empowered.warnings, []);
  const expiry = observedRuntime(empowered).profession.core.fulgorSeethe.expiresAt;
  const before = dots(empowered).filter((event) => event.at < expiry);
  const after = dots(empowered).filter((event) => event.at >= expiry);
  assert.ok(before.length > 0 && after.length > 0);
  for (const event of dots(empowered)) {
    const base = dots(baseline).find((candidate) => candidate.at === event.at);
    assert.equal(event.damage, base.damage * (event.at < expiry ? SEETHE_FACTOR : 1));
  }
});

test('old field impacts cannot reopen the window cleared by a newer Fulgor', () => {
  const result = run([cast(), wait(500), cast(), wait(4000)], {
    initialize: armSeethe,
    ticks: [0, 400, 800].map((atMs) => ({ atMs, coefficient: 0.1 })),
    probes: [[1, (runtime) => assert.equal(runtime.profession.core.fulgorSeethe, null)]]
  });
  assert.deepEqual(result.warnings, []);
});

test('Polyphony Fire Power affects direct strikes but not Fulgor payouts', () => {
  const simulate = (secondaryAttunement) =>
    run([cast(), wait(4000)], {
      scaling: 1,
      config: { specialization: 'Weaver', secondaryAttunement, selectedTraitIds: [TRAIT.ELEMENTAL_POLYPHONY] }
    });
  const fire = simulate('Fire');
  const water = simulate('Water');
  assert.deepEqual(fire.warnings, []);
  assert.deepEqual(water.warnings, []);
  assert.equal(total(fire), total(water));
  assert.ok(strikes(fire)[0].damage > strikes(water)[0].damage);
});

test('expired unpaid duration samples Power at payout after an attunement change', () => {
  const options = { scaling: 1, config: { selectedTraitIds: [TRAIT.EMPOWERING_FLAME] } };
  const baseline = run([cast(), wait(4000)], options);
  const changed = run([cast(), wait(4000)], {
    ...options,
    timeline: [
      {
        at: 0.4,
        run: (runtime) => {
          runtime.profession.core.primaryAttunement = 'Fire';
        }
      },
      {
        at: 1.4,
        run: (runtime) => {
          runtime.profession.core.primaryAttunement = 'Air';
        }
      }
    ]
  });
  assert.deepEqual(changed.warnings, []);
  assert.ok(dots(changed)[0].damage > dots(baseline)[0].damage);
  assert.equal(dots(changed).at(-1).damage, dots(baseline).at(-1).damage);
});

test('Fulgor joins the existing damage clock when another strike opens combat', () => {
  const result = run([wait(600), cast(), wait(4000)], {
    config: { conditionTickOffsetMs: 400 },
    initialize(runtime) {
      runtime.effects.emit({
        kind: 'packet',
        event: {
          type: 'damage',
          at: 0.24,
          source: 'Fixture',
          sourceId: 'fixture.opener',
          actorType: 'player',
          flatDamage: 1
        }
      });
    }
  });
  assert.deepEqual(result.warnings, []);
  assert.equal(dots(result)[0].at, 0.84);
  assert.equal(total(result), 120);
});

test('a lethal Fulgor strike cannot leave new debuff work on the dead target', () => {
  const result = run([cast(), wait(4000)], { config: { target: { health: 1 } } });
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(dots(result), []);
  assert.equal(observedRuntime(result).profession.core.fulgor, null);
});
