import assert from 'node:assert/strict';
import test from 'node:test';

import { baseAttributeInputs } from '#gw2/platform/attributes/inputs.js';
import { gw2Time } from '#gw2/platform/combat/clock.js';
import { createEnduranceController } from '#gw2/platform/combat/resources/endurance-controller.js';
import { createCanonicalCatalog } from '#gw2/platform/skills/catalog.js';
import { anchorResourceClock } from '#kernel/resources/accrual.js';
import { testProfession } from '#tests/fixtures/profession.js';
import { cast, wait } from '#tests/helpers/commands.js';
import { observeGw2Runtime } from '#tests/helpers/observed-runtime.js';

// The pilot owns its hooks directly; none of the production scheduler/resolver state factories are installed.
const catalog = createCanonicalCatalog({
  skills: [
    {
      id: 990001,
      name: 'Cast',
      weapon: 'Sword',
      castTimeMs: 1000,
      cooldown: 2,
      effects: [{ type: 'strike', coefficient: 1 }]
    },
    { id: 990002, name: 'Spend', castTimeMs: 0, effects: [] },
    { id: 990003, name: 'Long', castTimeMs: 2000, effects: [] },
    { id: 990004, name: 'Instant', castTimeMs: 0, effects: [{ type: 'boon', boon: 'might', stacks: 1, duration: 5 }] },
    { id: 990005, name: 'Independent', independentCast: true, castTimeMs: 1500, effects: [] },
    {
      id: 990006,
      name: 'Condition',
      castTimeMs: 0,
      effects: [{ type: 'condition', condition: 'Bleeding', stacks: 1, duration: 2 }]
    },
    { id: 990007, name: 'Ammo', castTimeMs: 0, ammo: 2, cooldown: 2, ammoCastLockout: 0.5, effects: [] },
    { id: 990008, name: 'Strike', weapon: 'Sword', castTimeMs: 0, effects: [{ type: 'strike', coefficient: 1 }] },
    {
      id: 990009,
      name: 'Restricted',
      castTimeMs: 1000,
      defaultInterruptMs: 500,
      canCastConcurrently: false,
      effects: []
    },
    {
      id: 990010,
      name: 'Overlapping Independent',
      independentCast: true,
      independentCastCanOverlap: true,
      castTimeMs: 1500,
      effects: []
    }
  ],
  weapons: ['Sword']
});

test('endurance spending agrees with readiness after fractional regeneration', () => {
  const pool = { value: 0, maximum: 100, updatedAt: 0, unitsPerSecond: 0 };
  const runtime = { time: 0, config: {}, history: [] };
  const endurance = createEnduranceController({
    clock: runtime,
    context: () => ({}),
    policy: { state: () => pool, maximum: () => 100, regenerationRate: () => 7.5 },
    intervals: (start, end) => [{ start, end, rate: 7.5 }]
  });
  endurance.spend(100);
  runtime.time = 6;
  endurance.advance();
  runtime.time = 6 + 2 / 3;
  endurance.advance();
  assert.equal(endurance.readyAt(50), runtime.time);
  endurance.spend(50);
  assert.equal(pool.value, 0);
  assert.throws(() => endurance.spend(1), /Insufficient endurance/);
});

test('shared lockout deadlines retry at the next absolute action tick', () => {
  // A 50 ms lockout expires off-grid, so its deferred command waits for the next 40 ms retry tick.
  const skill = {
    id: 990020,
    name: 'Lockout',
    castTimeMs: 0,
    effects: [],
    lockouts: [{ group: 'test', durationMs: 50 }]
  };
  const profession = { ...fixture(), catalog: createCanonicalCatalog({ skills: [skill] }) };
  const result = observeGw2Runtime({ profession, config, rotation: [wait(1360), cast(skill.id), cast(skill.id)] });
  assert.deepEqual(result.warnings, []);
  assert.equal(result.steps.findLast((step) => step.skillId === skill.id).start, 1440);
});
const config = {
  attributeInputs: baseAttributeInputs({ power: 1000, precision: 1000, ferocity: 0, conditionDamage: 0, expertise: 0 }),
  target: { armor: 1000, health: 0, conditions: {} },
  randomness: { mode: 'expected', seed: 123 }
};
function fixture(hooks = {}) {
  return {
    // Reuse the normalized contract so compiled damage evaluators are included.
    calculations: testProfession.calculations,
    id: 'live-fixture',
    catalog,
    skillSelectionCatalog: catalog,
    triggerListeners: new Map(),
    createState: () => ({
      energy: { value: 0, maximum: 10, updatedAt: 0, unitsPerSecond: 0 },
      accepted: [],
      completed: [],
      hits: 0
    }),
    // Select the resource and execution observations asserted at the planning boundary.
    projectPlanningState: ({ profession }) => ({
      energy: profession.energy,
      accepted: profession.accepted,
      hits: profession.hits
    }),
    resources: {
      energy: {
        kind: 'continuous',
        state: (runtime) => runtime.profession.energy,
        maximum: () => 10,
        initial: () => 0,
        recovery: () => 0
      }
    },
    onCastStart: (runtime, activation) => runtime.profession.accepted.push([activation.skill.name, runtime.time]),
    onCastCommit: (runtime, activation) => runtime.profession.completed.push([activation.skill.name, runtime.time]),
    ...hooks
  };
}

function run(rotation, options = {}) {
  return observeGw2Runtime({ profession: fixture(), config, rotation, ...options });
}

function packet(at, extra = {}) {
  return { type: 'damage', at, source: 'fixture', sourceId: 'hit', actorType: 'player', flatDamage: 10, ...extra };
}

test('one live state spends an actual hit gain before its estimated retry, with identical score execution', () => {
  let creates = 0;
  const contexts = new Set();
  const queries = new Set();
  const attempts = [];
  const profession = fixture({
    createState: () => {
      creates++;
      return fixture().createState();
    },
    availability(runtime, skill) {
      queries.add(runtime);
      assert.equal(Object.isFrozen(runtime), true);
      assert.equal('effects' in runtime, false);
      assert.equal('spend' in runtime.resourceController, false);

      if (skill.id !== 990002 || runtime.profession.energy.value >= 1) return { ready: true };

      attempts.push(runtime.time);
      return { ready: false, retryAt: 10, reason: 'Waiting for a hit', code: 'resource' };
    },
    onCastStart(runtime, activation) {
      contexts.add(runtime);
      fixture().onCastStart(runtime, activation);

      if (activation.skill.id === 990002) {
        runtime.profession.energy.value--;
        anchorResourceClock(runtime.profession.energy);
      }
    },
    reactions: {
      'damage.resolved': (runtime) => {
        contexts.add(runtime);
        runtime.profession.energy.value++;
        runtime.profession.hits++;
        anchorResourceClock(runtime.profession.energy);
      }
    }
  });
  const rotation = [cast(990001, { impactDelayMs: 500 }), cast(990002)];
  const detailed = run(rotation, { profession });
  assert.equal(creates, 1);
  assert.equal(contexts.size, 1);
  assert.equal(queries.size, 1);
  // Distinct per-run capabilities observe one owned state, without sharing mutation authority.
  assert.equal([...contexts][0].profession, [...queries][0].profession);
  assert.equal([...contexts][0].queries, [...queries][0]);
  assert.equal('cursor' in [...contexts][0], false);
  assert.equal('queue' in [...contexts][0], false);
  assert.deepEqual(attempts, [1, 1.52]);
  assert.deepEqual(detailed.planningState.profession.accepted.at(-1), ['Spend', 1.52]);
  assert.equal(detailed.planningState.profession.energy.value, 0);
  assert.equal(detailed.planningState.profession.hits, 1);
  const score = run(rotation, { profession, output: 'score' });
  for (const key of Object.keys(score).filter((key) => key !== 'output'))
    assert.deepEqual(detailed[key], score[key], key);
  assert.equal(creates, 2);
  assert.equal(contexts.size, 2);
  assert.equal(queries.size, 2);
});

test('continuous recovery retries at the action tick covering its finite threshold without polling', () => {
  // Recovery continues through the rounded retry boundary instead of crediting the cost early.
  const attempts = [];
  const result = run([cast(990002)], {
    profession: fixture({
      initialize(runtime) {
        runtime.profession.energy.unitsPerSecond = 2;
        anchorResourceClock(runtime.profession.energy);
      },
      availability(runtime) {
        attempts.push(runtime.time);
        return runtime.profession.energy.value >= 3
          ? { ready: true }
          : { ready: false, retryAt: 1.5, reason: 'Recovering', code: 'resource' };
      }
    })
  });
  assert.deepEqual(attempts.slice(0, -Object.keys(result.planningState.availability).length), [0, 1.52]);
  assert.equal(result.rotationEndTime, 1.52);
  assert.equal(result.planningState.profession.energy.value, 3.04);
});

test('explicit overlaps use the previous player start and waits join independent lanes', () => {
  const result = run([cast(990003), cast(990004, { concurrentOffsetMs: 500 }), cast(990005), wait(100), cast(990002)]);
  assert.deepEqual(result.planningState.profession.accepted, [
    ['Long', 0],
    ['Instant', 0.52],
    ['Independent', 0.52],
    ['Spend', 2.16]
  ]);
  assert.equal(result.rotationEndTime, 2.16);
  assert.ok(result.events.some((event) => event.type === 'buff' && event.at === 0.52));
  const backdated = run([cast(990003), wait(1000), cast(990001, { concurrentOffsetMs: 100 })]);
  assert.match(backdated.warnings[0].message, /cannot backdate/);
});

// A Wait idles the player. An overlappable companion command animates beside the player, so it must not postpone
// the Wait or the cast after it, yet the rotation still ends only once that companion animation finishes.
test('waits ignore overlappable companion commands, which still extend the rotation end', () => {
  const result = run([cast(990010), wait(100), cast(990002)]);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.planningState.profession.accepted, [
    ['Overlapping Independent', 0],
    ['Spend', 0.12]
  ]);
  assert.equal(result.rotationEndTime, 1.52);
});

// A wait can end between queued events. Later companion work belongs to the report and explicit observations.
test('rotation planning stops at the player wait while the companion continues', () => {
  const rotation = [cast(990010), wait(400)];
  const profession = fixture({ projectPlanningState: ({ profession }) => ({ completed: profession.completed }) });
  const preview = run(rotation, { profession });
  const extended = run(rotation, { profession, observation: { kind: 'tail', durationMs: 400 } });
  assert.equal(preview.planningState.atSeconds, 0.4);
  assert.equal(preview.planningState.profession.completed.length, 0);
  assert.equal(extended.planningState.atSeconds, extended.observationEndTime);
  assert.equal(extended.planningState.profession.completed.length, 1);
});

// Reporting follows the activation identity after deferral without retiming the player's command reservations.
test('companion steps report executed animations instead of queued reservations', () => {
  const result = run([cast(990005), cast(990003), wait(2000)], {
    profession: fixture({
      prepareEvent(_runtime, event) {
        return event.type === 'action' && event.skillId === 990005 && event.actorType === 'player' ? null : event;
      },
      onCastStart(runtime, activation) {
        if (activation.skill.id !== 990005) return;

        const action = {
          type: 'action',
          source: 'companion',
          sourceId: 990005,
          skillId: 990005,
          actorType: 'summon',
          at: 0.4,
          endsAt: 1.2,
          fullEndsAt: 1.6,
          activationId: activation.id
        };
        runtime.effects.emit({ kind: 'packet', event: action });
        runtime.effects.emit({
          kind: 'packet',
          event: { ...action, at: 2, endsAt: 3, fullEndsAt: 3, activationId: 'automatic' }
        });
      }
    })
  });
  assert.deepEqual(result.warnings, []);
  const companion = result.steps.find((step) => step.skillId === 990005);
  assert.equal(companion.start, 400);
  assert.equal(companion.interrupted, true);
  const player = result.steps.find((step) => step.skillId === 990003);
  assert.equal(player.start, 0);
});

test('forbidden concurrent commands are rejected without reserving a cast lane', () => {
  const result = run([cast(990003), cast(990009, { concurrentOffsetMs: 500 }), cast(990002)]);
  assert.match(result.warnings[0].message, /cannot be cast concurrently/);
  assert.deepEqual(
    result.planningState.profession.accepted.map(([name]) => name),
    ['Long', 'Spend']
  );
});

test('completion commits cooldowns and ammo before the next command at the same instant', () => {
  const completion = [];
  const profession = fixture({
    onCastCommit(runtime, activation) {
      completion.push({
        id: activation.skill.id,
        at: runtime.time,
        readyAt: runtime.cooldownController.readyAt(activation.skill.id),
        charges: runtime.cooldownController.readAmmo(activation.skill.id)?.charges
      });
    }
  });
  const casts = run([cast(990001), cast(990001)], { profession });
  assert.deepEqual(
    casts.steps.map((step) => step.start),
    [0, 2600]
  );
  assert.equal(completion[0].readyAt, 2.6);
  const ammo = run([cast(990007), cast(990007), cast(990007)], { profession });
  assert.deepEqual(
    ammo.steps.map((step) => step.start),
    [0, 400, 1600]
  );
  assert.equal(completion.find((entry) => entry.id === 990007).charges, 1);
});

test('ammo recharge consumes one entitlement per cast', () => {
  let claims = 0;
  const result = run([cast(990007), cast(990007)], {
    profession: fixture({
      rechargeWork: (_runtime, _skill, work) => work * 0.8,
      reserveRecharge(_runtime, _skill, work) {
        claims++;
        return work * 0.5;
      }
    })
  });
  // Each charge receives both the persistent reduction and one reserved entitlement.
  assert.equal(claims, 2);
  assert.equal(result.planningState.ammoBySkillId[990007].nextRechargeAt, 0.64);
});

test('a final completion can extend input recovery before the tail is fixed once', () => {
  const result = run([cast(990001)], {
    observation: { kind: 'tail', durationMs: 500 },
    profession: fixture({
      onCastCommit(runtime) {
        runtime.castController.lockInputUntil(runtime.time + 0.4);
        runtime.schedule('recover', 1.4);
      },
      tasks: {
        recover(runtime) {
          runtime.castController.lockInputUntil(1.8);
        }
      }
    })
  });
  assert.equal(result.rotationEndTime, 1.8);
  assert.equal(result.observationEndTime, 2.32);
});

test('conditions establish first damage on a shared pulse and respect the inclusive tail cutoff', () => {
  const detailed = run([cast(990006)], { observation: { kind: 'tail', durationMs: 1500 } });
  const score = run([cast(990006)], { observation: { kind: 'tail', durationMs: 1500 }, output: 'score' });
  assert.equal(detailed.rotationEndTime, 0);
  assert.equal(detailed.firstHitTime, 1);
  assert.equal(detailed.conditionDamage, 22);
  assert.equal(detailed.totalDamage, score.totalDamage);
  assert.equal(detailed.resolvedEvents.find((event) => event.type === 'condition').activeDuration, 1.52);
  assert.equal(run([cast(990006)], { observation: { kind: 'absolute', endTimeMs: 2000 } }).conditionDamage, 44);
  assert.equal(run([cast(990006)], { observation: { kind: 'absolute', endTimeMs: 1960 } }).conditionDamage, 22);
});

test('condition settlement and its reactions precede command readiness and same-time strikes', () => {
  const result = run([cast(990006), wait(1000), cast(990002), cast(990008)], {
    profession: fixture({
      reactions: {
        'condition-tick.resolved': (runtime) => {
          runtime.profession.energy.value++;
        }
      },
      availability(runtime, skill) {
        return skill.id !== 990002 || runtime.profession.energy.value > 0
          ? { ready: true }
          : { ready: false, retryAt: null, reason: 'No payout', code: 'resource' };
      }
    })
  });
  assert.deepEqual(result.warnings, []);
  assert.equal(result.firstHitTime, 1);
  assert.equal(result.planningState.profession.accepted.at(-1)[1], 1);
  assert.ok(result.strikeDamage > 0);
});

// Tied instant grants affect damage in both output modes without shifting either command or impact.
test('instant grants apply before same-time strikes in detailed and score execution', () => {
  const baseline = run([cast(990001), wait(40)]);
  const rotation = [cast(990001), cast(990004, { concurrentOffsetMs: 1000 }), wait(40)];
  const detailed = run(rotation);
  const score = run(rotation, { output: 'score' });
  assert.deepEqual(detailed.warnings, []);
  assert.ok(detailed.strikeDamage > baseline.strikeDamage);
  assert.equal(detailed.totalDamage, score.totalDamage);
  const hit = detailed.resolvedEvents.find((event) => event.type === 'damage');
  const grant = detailed.resolvedEvents.find((event) => event.type === 'buff' && event.kind === 'might');
  assert.ok(grant);
  assert.equal(grant.at, hit.at);
  assert.ok(detailed.resolvedEvents.indexOf(grant) < detailed.resolvedEvents.indexOf(hit));
});

// Grant admission must not overtake completion, including when that completion has no damage payload.
test('tied instant grants preserve the preceding cast completion', () => {
  for (const skillId of [990001, 990003]) {
    const order = [];
    const duration = catalog.skillsById.get(skillId).castTimeMs;
    run([cast(skillId), cast(990004, { concurrentOffsetMs: duration })], {
      profession: fixture({
        onCastStart(_runtime, activation) {
          order.push(['start', activation.skill.id]);
        },
        onCastCommit(_runtime, activation) {
          order.push(['commit', activation.skill.id]);
        }
      })
    });
    assert.deepEqual(order, [
      ['start', skillId],
      ['commit', skillId],
      ['start', 990004],
      ['commit', 990004]
    ]);
  }
});

// Empty instant transitions and damaging commands must observe the preceding hit and its state changes.
test('boon-granting bar transitions cannot overtake a tied strike', () => {
  const baseline = run([cast(990001), wait(40)]);
  for (const inputCategory of ['bar-swap', 'weapon-swap']) {
    const profession = fixture({
      catalog: createCanonicalCatalog({
        skills: [...catalog.skillsById.values()].map((skill) =>
          skill.id === 990004 ? { ...skill, inputCategory } : skill
        )
      })
    });
    const result = run([cast(990001), cast(990004, { concurrentOffsetMs: 1000 }), wait(40)], { profession });
    assert.deepEqual(result.warnings, []);
    assert.equal(result.strikeDamage, baseline.strikeDamage);
    const hitIndex = result.resolvedEvents.findIndex((event) => event.type === 'damage');
    const grantIndex = result.resolvedEvents.findIndex((event) => event.type === 'buff' && event.kind === 'might');
    assert.ok(hitIndex >= 0 && grantIndex > hitIndex);
  }
});

test('concurrent transitions and attacks retain ordinary hit ordering', () => {
  for (const skillId of [990002, 990008]) {
    const order = [];
    run([cast(990001), cast(skillId, { concurrentOffsetMs: 1000 })], {
      profession: fixture({
        onCastStart(_runtime, activation) {
          order.push(['start', activation.skill.id]);
        },
        reactions: {
          'damage.resolved'(_runtime, event) {
            order.push(['hit', event.skillId]);
          }
        }
      })
    });
    assert.ok(
      order.findIndex(([kind, id]) => kind === 'hit' && id === 990001) <
        order.findIndex(([kind, id]) => kind === 'start' && id === skillId)
    );
  }
});

// Post-strike rewards retain causal placement even when an instant attack ties an older queued hit.
test('instant attacks do not promote their post-strike buffs, conditions, or tasks', () => {
  const trace = [];
  const result = run([cast(990001), cast(990008, { concurrentOffsetMs: 1000 })], {
    profession: fixture({
      catalog: createCanonicalCatalog({
        skills: [...catalog.skillsById.values()].map((skill) =>
          skill.id === 990008 ? { ...skill, effects: [] } : skill
        )
      }),
      onCastCommit(runtime, activation) {
        if (activation.skill.id !== 990008) return;

        // Shatter-style owners emit the player strike followed by its reward within one commit.
        runtime.effects.emit({ kind: 'packet', event: packet(runtime.time, { skillId: 990008 }) });
        runtime.effects.emit({
          kind: 'packet',
          event: {
            type: 'buff',
            at: runtime.time,
            source: 'fixture',
            sourceId: 'reward',
            actorType: 'player',
            kind: 'might',
            stacks: 1,
            duration: 5
          }
        });
        runtime.effects.emit({
          kind: 'packet',
          event: {
            type: 'condition',
            at: runtime.time,
            source: 'fixture',
            sourceId: 'reward',
            actorType: 'player',
            condition: 'Vulnerability',
            stacks: 1,
            duration: 5
          }
        });
        runtime.schedule('reward', runtime.time);
      },
      tasks: {
        reward() {
          trace.push('task');
        }
      },
      reactions: {
        'damage.resolved'(_runtime, event) {
          trace.push(event.skillId);
        },
        'buff.applied'(_runtime, event) {
          if (event.sourceId === 'reward') trace.push('buff');
        },
        'condition.applied'(_runtime, event) {
          if (event.sourceId === 'reward') trace.push('condition');
        }
      }
    })
  });
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(trace, [990001, 990008, 'buff', 'condition', 'task']);
});

// A task must declare grant timing because arbitrary callbacks can remove buffs or complete other actions.
test('scheduled grant tasks and direct grants expose the same buffs to tied damage', () => {
  const damages = [];
  for (const mode of ['packet', 'task']) {
    const grant = (runtime, at = runtime.time) =>
      runtime.effects.emit({
        kind: 'packet',
        event: {
          type: 'buff',
          at,
          source: 'fixture',
          sourceId: 'grant',
          actorType: 'player',
          kind: 'might',
          stacks: 1,
          duration: 5
        }
      });
    const result = run([cast(990003)], {
      profession: fixture({
        onCastStart(runtime) {
          runtime.effects.emit({
            kind: 'packet',
            event: packet(1, { flatDamage: undefined, coefficient: 1, weaponStrength: 1000 })
          });

          if (mode === 'packet') grant(runtime, 1);
          else runtime.schedule('grant', 1, null, undefined, 0, 'buffs');
        },
        tasks: { grant: (runtime) => grant(runtime) }
      })
    });
    damages.push(result.strikeDamage);
  }

  assert.deepEqual(damages, [1030, 1030]);
});

// Grants already scheduled for impact time use the same ordering as grants from instant commands.
test('a scheduled boon changes tied strike damage without changing its timestamp', () => {
  const profession = (grant) =>
    fixture({
      onCastStart(runtime, activation) {
        fixture().onCastStart(runtime, activation);
        runtime.effects.emit({
          kind: 'packet',
          event: packet(1, { flatDamage: undefined, coefficient: 1, weaponStrength: 1000 })
        });

        if (grant)
          runtime.effects.emit({
            kind: 'packet',
            event: {
              type: 'buff',
              at: 1,
              source: 'fixture',
              sourceId: 'scheduled-might',
              actorType: 'player',
              kind: 'might',
              stacks: 1,
              duration: 5
            }
          });
      }
    });
  const baseline = run([cast(990003)], { profession: profession(false) });
  const active = run([cast(990003)], { profession: profession(true) });
  assert.deepEqual(active.warnings, []);
  assert.ok(active.strikeDamage > baseline.strikeDamage);
  assert.equal(active.firstHitTime, baseline.firstHitTime);
});

// Immediate grants use the same buff-before-damage rule even when authored after the strike in one skill.
test('an instant skill resolves its own buff before its strike', () => {
  const skill = {
    id: 990021,
    name: 'Strike and might',
    weapon: 'Sword',
    castTimeMs: 0,
    effects: [
      { type: 'strike', coefficient: 1 },
      { type: 'boon', boon: 'might', stacks: 1, duration: 5 }
    ]
  };
  const profession = { ...fixture(), catalog: createCanonicalCatalog({ skills: [skill] }) };
  const result = run([cast(skill.id)], { profession });
  assert.deepEqual(result.warnings, []);
  const hit = result.resolvedEvents.find((event) => event.type === 'damage');
  const buff = result.resolvedEvents.find((event) => event.type === 'buff' && event.kind === 'might');
  assert.equal(buff.at, hit.at);
  assert.ok(result.resolvedEvents.indexOf(buff) < result.resolvedEvents.indexOf(hit));
});

// A failed early readiness probe must leave the overlap available to consume a gain from the queued hit.
test('blocked concurrent commands retry after same-time hit gains', () => {
  const result = run([cast(990001), cast(990004, { concurrentOffsetMs: 1000 })], {
    profession: fixture({
      reactions: {
        'damage.resolved': (runtime) => {
          runtime.profession.energy.value++;
        }
      },
      availability(runtime, skill) {
        return skill.id !== 990004 || runtime.profession.energy.value > 0
          ? { ready: true }
          : { ready: false, retryAt: null, reason: 'No hit gain', code: 'resource' };
      }
    })
  });
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.planningState.profession.accepted.at(-1), ['Instant', 1]);
});

test('explicit and inherited combat starts gate early hostile effects even before a marker is reached', () => {
  const result = run([cast(990006), wait(1000), { type: 'combat-start' }, cast(990006), wait(1000)]);
  assert.equal(result.firstHitTime, 2);
  assert.equal(result.conditionDamage, 22);
  assert.equal(result.combatStartTime, 1);
  const inherited = run([cast(990008)], { combatStartTime: 5 });
  assert.equal(inherited.totalDamage, 0);
  assert.equal(inherited.combatStartTime, 5);
  assert.throws(() => run([{ type: 'combat-start' }], { combatStartTime: 0 }), /one owner/);
});

test('authored combat boundaries include simultaneous impacts before the marker command drains', () => {
  // The cursor can publish its next marker without predicting casts; packets strictly before it remain excluded.
  const profession = fixture({
    onCastStart(runtime, activation) {
      fixture().onCastStart(runtime, activation);
      for (const at of [0, 0.499999, 0.5, 1]) runtime.effects.emit({ kind: 'packet', event: packet(at) });
    },
    reactions: {
      'damage.resolved'(runtime) {
        runtime.profession.hits++;
      }
    },
    onCastCommit(runtime, activation) {
      fixture().onCastCommit(runtime, activation);
      runtime.castController.lockInputUntil(runtime.time + 0.2);
    }
  });
  for (const [marker, start, hits] of [
    [{ type: 'combat-start', concurrentOffsetMs: 0 }, 0, 4],
    [{ type: 'combat-start', concurrentOffsetMs: 500 }, 0.52, 3],
    [{ type: 'combat-start' }, 2, 0]
  ]) {
    const authored = run([cast(990003), marker], { profession });
    const inherited = run([cast(990003)], { profession, combatStartTime: start });
    assert.equal(authored.combatStartTime, gw2Time(start));
    assert.equal(authored.planningState.profession.hits, hits);
    assert.equal(authored.totalDamage, inherited.totalDamage);
    assert.equal(authored.rotationEndTime, 2.2);
  }

  const completed = run([cast(990001), { type: 'combat-start' }]);
  assert.equal(completed.firstHitTime, 1);
  assert.ok(completed.totalDamage > 0);
});

test('absolute horizons reject unfinished commands, lanes and recovery instead of truncating', () => {
  for (const rotation of [[cast(990003)], [wait(2000)], [cast(990005)]]) {
    assert.throws(
      () => run(rotation, { observation: { kind: 'absolute', endTimeMs: 1000 } }),
      /cannot precede rotation end/
    );
  }

  assert.throws(
    () =>
      run([cast(990004)], {
        observation: { kind: 'absolute', endTimeMs: 0 },
        profession: fixture({
          onCastCommit(runtime) {
            runtime.castController.lockInputUntil(1);
          }
        })
      }),
    /cannot precede rotation end/
  );
});

test('empty rotations finalize at zero and environment damage respects the observation boundary', () => {
  const profession = fixture();
  // Queue bounds are covered by condition-resolution; this boundary owns the observed damage window.
  const ambient = { ...config, target: { ...config.target, conditions: { Bleeding: 2 } } };
  const empty = run([], { config: ambient, profession });
  const tail = run([], { config: ambient, profession, observation: { kind: 'tail', durationMs: 3000 } });
  assert.equal(empty.observationEndTime, 0);
  assert.equal(empty.environmentDamage, 0);
  assert.equal(tail.rotationEndTime, 0);
  assert.equal(tail.environmentDamage, 132);
  assert.equal(tail.totalDamage, 0);
});

test('lethal siblings finish but post-death hits grant nothing while self commands and cooldowns continue', () => {
  let owner;
  const profession = fixture({
    initialize(runtime) {
      owner = runtime;
      runtime.effects.emit({ kind: 'packet', event: packet(0.5, { activationId: 'lethal' }) });
      runtime.effects.emit({ kind: 'packet', event: packet(0.5, { activationId: 'lethal' }) });
      runtime.effects.emit({ kind: 'packet', event: packet(0.5, { activationId: 'other' }) });
      runtime.effects.emit({ kind: 'packet', event: packet(1.5, { activationId: 'later' }) });
    },
    reactions: {
      'damage.resolved': (runtime) => {
        runtime.profession.hits++;
      }
    }
  });
  const options = { profession, config: { ...config, target: { ...config.target, health: 10 } } };
  const result = run([wait(1000), cast(990001)], options);
  assert.equal(result.totalDamage, 20);
  assert.equal(result.deathTime, 0.52);
  assert.equal(result.combatEndTime, 0.52);
  assert.equal(result.planningState.profession.hits, 1);
  assert.equal(result.planningState.atSeconds, 2);
  assert.equal(result.planningState.cooldownsBySkillId[990001].readyAtMs, 3600);
  result.planningState.profession.hits = 999;
  assert.equal(owner.profession.hits, 1);
  assert.equal(run([wait(1000), cast(990001)], { ...options, output: 'score' }).totalDamage, 20);
});

test('off-target and late packets grant no resource; hard denial does not wait for a predicted gain', () => {
  const profession = fixture({
    reactions: {
      'damage.resolved': (runtime) => {
        runtime.profession.hits++;
      }
    },
    availability(_runtime, skill) {
      return skill.id === 990002
        ? { ready: false, retryAt: null, reason: 'No resource', code: 'resource' }
        : { ready: true };
    }
  });
  const result = run([cast(990001, { offTarget: true }), cast(990002), cast(990001, { impactDelayMs: 100 })], {
    profession
  });
  assert.equal(result.totalDamage, 0);
  assert.equal(result.planningState.profession.hits, 0);
  assert.match(result.warnings[0].message, /No resource/);
});

// Resource legality belongs to the earliest usable cast instant, after existing cooldown work and its intervening impacts.
test('cooldown waits settle accepted resource gains before a hard affordability decision', () => {
  const simulate = (impactAt) => {
    const attempts = [];
    const result = run([cast(990002)], {
      profession: fixture({
        initialize(runtime) {
          runtime.cooldownController.startRecharge(catalog.skillsById.get(990002), 0, 2);
          runtime.effects.emit({ kind: 'packet', event: packet(impactAt) });
        },
        reactions: { 'damage.resolved': (runtime) => runtime.resourceController.grant('energy', 1) },
        availability(runtime) {
          attempts.push(runtime.time);
          return runtime.resourceController.value('energy') > 0
            ? { ready: true }
            : { ready: false, retryAt: null, reason: 'No resource', code: 'resource' };
        }
      })
    });
    return { result, attempts };
  };

  const accepted = simulate(1);
  assert.deepEqual(accepted.attempts.slice(0, -Object.keys(accepted.result.planningState.availability).length), [1.6]);
  assert.deepEqual(accepted.result.warnings, []);
  assert.equal(accepted.result.steps[0].start, 1600);
  const late = simulate(3);
  assert.deepEqual(late.attempts.slice(0, -Object.keys(late.result.planningState.availability).length), [1.6]);
  assert.equal(late.result.steps[0].invalid, true);
  assert.equal(late.result.planningState.profession.energy.value, 0);
});

test('registered internal work detaches payloads and owner cancellation cannot cancel a later generation', () => {
  const seen = [];
  run([wait(1000)], {
    profession: fixture({
      initialize(runtime) {
        const payload = { amount: 1 };
        runtime.schedule('grant', 0.5, payload, { id: 'pool', generation: 0 });
        runtime.schedule('grant', 0.5, payload, { id: 'pool', generation: 1 });
        payload.amount = 99;
        runtime.cancelOwner({ id: 'pool', generation: 0 });
      },
      tasks: {
        grant(_runtime, data) {
          seen.push(data.amount);
        }
      }
    })
  });
  assert.deepEqual(seen, [1]);
  assert.throws(
    () =>
      run([], {
        profession: fixture({
          initialize(runtime) {
            runtime.schedule('missing', 0);
          }
        })
      }),
    /No task handler/
  );
});

test('cast tasks detach snapshots, retain catalog callbacks, and preserve priority and owner lifetimes', () => {
  // Deferred work survives cast completion without cloning executable declarations or sharing mutable payloads.
  const seen = [];
  let accepted;
  const taskCatalog = createCanonicalCatalog({
    skills: [
      {
        id: 990021,
        name: 'Callback skill',
        weapon: 'Sword',
        castTimeMs: 1000,
        effects: [{ type: 'strike', coefficient: 1, when: () => true }],
        tasks: [{ type: 'authored', atMs: 500, timingAnchor: 'castEnd' }]
      }
    ]
  });
  const inspect = (runtime, data) => {
    assert.equal(data.cast.skill, taskCatalog.skillsById.get(990021));
    assert.equal(data.cast.skill.effects[0].when(), true);
    assert.notEqual(data.cast, accepted);
    assert.notEqual(data.cast.command, accepted.command);
    assert.equal(data.cast.id, accepted.id);
    assert.equal(data.cast.command.impactDelayMs, 250);
    seen.push([data.label ?? data.taskDefinition.type, runtime.time]);
  };

  const result = run([cast(990021, { impactDelayMs: 250 }), wait(1000)], {
    profession: fixture({
      catalog: taskCatalog,
      onCastStart(runtime, activation) {
        accepted = activation;
        const data = { label: 'early', cast: { id: 'authored-imposter' } };
        const owner = { id: 'cast-task', generation: 0 };
        runtime.scheduleForCast('inspect', 1.5, activation, data, owner, -10);
        runtime.scheduleForCast('inspect', 1.5, activation, { label: 'cancelled' }, { ...owner, generation: 1 });
        runtime.scheduleForCast('inspect', 1.5, activation, { label: 'late' }, undefined, 20);
        data.label = 'mutated';
        owner.generation = 2;
        runtime.cancelOwner({ id: 'cast-task', generation: 1 });
        assert.throws(() => runtime.scheduleForCast('missing', 1.5, activation), /No task handler/);
        assert.throws(() => runtime.scheduleForCast('inspect', 1.5, activation, { callback() {} }), /serializable/);
        assert.throws(
          () => runtime.scheduleForCast('inspect', 1.5, { ...activation, skill: { id: 'missing' } }),
          /Unknown cast task skill/
        );
      },
      tasks: { inspect, authored: inspect }
    })
  });
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(seen, [
    ['early', 1.52],
    ['authored', 1.52],
    ['late', 1.52]
  ]);
});

test('authored waits still block explicit instant overlaps, whose effects precede the following command', () => {
  const result = run([wait(1000), cast(990004, { concurrentOffsetMs: 0 }), cast(990002)], {
    profession: fixture({
      availability(runtime, skill) {
        if (skill.id === 990002) assert.equal(runtime.combat.boonApplications('might').length, 1);

        return { ready: true };
      }
    })
  });
  assert.deepEqual(result.planningState.profession.accepted, [
    ['Instant', 1],
    ['Spend', 1]
  ]);
});

test('derived effects inherit their cause and settle before an independent same-time packet', () => {
  const observed = [];
  run([wait(1000)], {
    profession: fixture({
      initialize(runtime) {
        runtime.effects.emit({ kind: 'packet', event: packet(1, { sourceId: 'first' }) });
        runtime.effects.emit({ kind: 'packet', event: packet(1, { sourceId: 'second' }) });
      },
      reactions: {
        'damage.resolved': (runtime, event) => {
          observed.push([event.sourceId, runtime.profession.energy.value]);

          if (event.sourceId === 'first')
            runtime.effects.emit({
              kind: 'packet',
              event: { type: 'fixture.grant', at: 1, source: 'fixture', sourceId: 'gain', actorType: 'player' }
            });
        }
      },
      eventHandlers: {
        'fixture.grant': (runtime) => {
          runtime.profession.energy.value = 1;
        }
      }
    })
  });
  assert.deepEqual(observed, [
    ['first', 0],
    ['second', 1]
  ]);
});

test('transient Alacrity grants leave the permanent cooldown rate unchanged', () => {
  const result = run([cast(990001), cast(990001)], {
    profession: fixture({
      initialize(runtime) {
        runtime.effects.emit({
          kind: 'packet',
          event: {
            type: 'buff',
            kind: 'alacrity',
            at: 2,
            duration: 10,
            stacks: 1,
            source: 'fixture',
            sourceId: 'alacrity',
            actorType: 'player'
          }
        });
      }
    })
  });
  assert.equal(result.steps[1].start, 2600);
});

test('same-time condition owners finish their lethal batch without granting new post-death reactions', () => {
  const result = run([cast(990006), wait(2000), cast(990004)], {
    config: { ...config, target: { ...config.target, health: 20, conditions: { Bleeding: 1 } } }
  });
  assert.equal(result.deathTime, 1);
  assert.equal(result.environmentDamage, 22);
  assert.equal(result.conditionDamage, 22);
  assert.equal(result.combatEndTime, 1);
  assert.equal(result.planningState.atSeconds, 2);
});

test('detailed and score outputs share all numerical boundaries across the phase-2 exit scenarios', () => {
  for (const [rotation, options] of [
    [[cast(990003), cast(990004, { concurrentOffsetMs: 500 }), cast(990005)], {}],
    [[cast(990006)], { observation: { kind: 'tail', durationMs: 2500 } }],
    [[cast(990008)], { observation: { kind: 'absolute', endTimeMs: 1000 } }],
    [[cast(990008), wait(1000), cast(990004)], { config: { ...config, target: { ...config.target, health: 1 } } }],
    [[wait(1000), { type: 'combat-start' }, cast(990001)], {}]
  ]) {
    const detailed = run(rotation, options);
    const score = run(rotation, { ...options, output: 'score' });
    for (const key of Object.keys(score).filter((key) => key !== 'output'))
      assert.deepEqual(detailed[key], score[key], key);
  }
});

// Cancellation follows exact lifetime ownership, independently of a committed cast's attribution and descendants.
test('one owner generation cancels its task and packet while committed descendants retain their own lifetimes', () => {
  const seen = [];
  const result = run([cast(990008), wait(1000)], {
    profession: fixture({
      onCastStart(context, activation) {
        const old = { id: 'cast-life', generation: 0 };
        const next = { id: 'cast-life', generation: 1 };
        context.scheduleForCast('inspect', 0.5, activation, { label: 'cancelled-task' }, old);
        context.scheduleForCast('inspect', 0.5, activation, { label: 'surviving-task' }, next);
        for (const [sourceId, owner] of [
          ['cancelled-packet', old],
          ['next-packet', next],
          ['committed-descendant', { id: 'projectile', generation: 0 }]
        ])
          context.effects.emit({
            kind: 'packet',
            event: packet(0.5, { sourceId }),
            owner,
            cast: { activationId: activation.id, skillId: activation.skill.id }
          });
        context.cancelOwner(old);
      },
      tasks: {
        inspect(_context, data) {
          seen.push(data.label);
        }
      }
    })
  });
  assert.deepEqual(seen, ['surviving-task']);
  const ids = result.events.map((event) => event.sourceId);
  assert.equal(ids.includes('cancelled-packet'), false);
  assert.equal(ids.includes('next-packet'), true);
  assert.equal(ids.includes('committed-descendant'), true);
});

// Cleanup retires a grant after deadline gameplay; an older expiry cannot retire a rearmed identity.
test('flip expiry preserves same-deadline replacements until gameplay has settled', () => {
  const observed = [];
  const result = run([wait(1000)], {
    profession: fixture({
      initialize(context) {
        context.armFlip(990008, { expiresAt: 1 });
        const replacement = context.armFlip(990008, { expiresAt: 1, uses: 2 });
        context.consumeFlip(990008);
        assert.equal(context.flips[990008].expiresAt, replacement.expiresAt);
        context.schedule('observe', 1);
      },
      tasks: {
        observe(context) {
          observed.push(context.flips[990008]?.remainingUses);
        }
      }
    })
  });
  assert.deepEqual(observed, [1]);
  assert.deepEqual(result.warnings, []);
});
