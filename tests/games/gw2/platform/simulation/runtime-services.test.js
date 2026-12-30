import assert from 'node:assert/strict';
import test from 'node:test';
import { SIGIL_IDS } from '@kadenar/gw2-build-calculator/equipment';

import { simulationEventLogRows } from '#gw2/app/results/event-log.js';
import { baseAttributeInputs } from '#gw2/platform/attributes/inputs.js';
import { createDiscreteResourceClock } from '#gw2/platform/combat/resources/clock.js';
import { createEnduranceController } from '#gw2/platform/combat/resources/endurance-controller.js';
import { createResourceController } from '#gw2/platform/combat/resources/resource-controller.js';
import { RELIC_IDS } from '#gw2/platform/equipment/relics/data.js';
import { createCastQueries } from '#gw2/platform/execution/cast-contracts.js';
import { createCooldownController } from '#gw2/platform/execution/cooldowns.js';
import { defineNativeModule, defineNativeProfession } from '#gw2/platform/profession-definition/profession.js';
import { effectStateAt } from '#gw2/platform/results/effect-report.js';
import { createExecutionCoordinator } from '#gw2/platform/simulation/coordinator.js';
import { createInternalWorkFactory } from '#gw2/platform/simulation/internal-work.js';
import { createRuntimeTaskScheduler } from '#gw2/platform/simulation/task-scheduler.js';
import { createResourceClock } from '#kernel/resources/accrual.js';
import { cast, wait } from '#tests/helpers/commands.js';
import { observedRuntime, observeGw2Runtime } from '#tests/helpers/observed-runtime.js';

// Native fixtures exercise the same state and hook composition that profession waves will migrate to.
const skills = [
  {
    id: 991001,
    name: 'Hit',
    weapon: 'Sword',
    castTimeMs: 0,
    effects: [{ type: 'strike', coefficient: 1, forceCrit: true }]
  },
  {
    id: 991002,
    name: 'Channel',
    weapon: 'Sword',
    castTimeMs: 1000,
    cooldown: 2,
    effects: [{ type: 'strike', coefficient: 1, forceCrit: true }]
  },
  { id: 991003, name: 'Might', castTimeMs: 0, effects: [{ type: 'boon', boon: 'might', stacks: 1, duration: 2 }] },
  { id: 991004, name: 'Step', castTimeMs: 0, shadowstepSkill: true, effects: [] },
  { id: 991014, name: 'Deception', castTimeMs: 0, skillFamily: 'Deception', peithaImpactDelayMs: 1000, effects: [] },
  {
    id: 991005,
    name: 'Field',
    castTimeMs: 0,
    effects: [],
    comboFields: [{ ownerId: 'live', fieldType: 'Fire', duration: 2 }]
  },
  {
    id: 991006,
    name: 'Blast',
    castTimeMs: 1000,
    effects: [],
    comboFinishers: [{ ownerId: 'live', finisherType: 'Blast', chance: 1 }]
  },
  { id: 991007, name: 'Spend', castTimeMs: 0, effects: [] },
  {
    id: 991009,
    name: 'Late Might',
    castTimeMs: 1000,
    effects: [{ type: 'boon', boon: 'might', duration: 2, stacks: 1 }]
  },
  { id: 991010, name: 'Dodge', castTimeMs: 0, effects: [], evades: true },
  { id: 991011, name: 'Heal', type: 'Heal', castTimeMs: 1000, effects: [] },
  { id: 991012, name: 'Elite', type: 'Elite', castTimeMs: 1000, effects: [] },
  {
    id: 991013,
    name: 'Profession strike',
    type: 'Profession',
    weapon: 'Sword',
    castTimeMs: 0,
    cooldown: 20,
    effects: [{ type: 'strike', coefficient: 1 }]
  },
  {
    id: 991008,
    name: 'Root',
    castTimeMs: 0,
    effects: [{ type: 'condition', condition: 'Immobilized', duration: 1, stacks: 1 }]
  }
];
const config = {
  attributeInputs: baseAttributeInputs({ power: 1000, precision: 3000, ferocity: 0, conditionDamage: 0, expertise: 0 }),
  target: { armor: 1000, health: 0, conditions: {} },
  randomness: { mode: 'expected', seed: 919 }
};
// Each fixture owns fresh resource clocks and hook observations for an isolated runtime.
function native(hooks = {}, modifiers = {}) {
  const core = defineNativeModule({
    id: 'Core',
    data: { skills: skills, weapons: ['Sword'] },
    state: {
      create: () => ({
        energy: createResourceClock(),
        pages: createDiscreteResourceClock(),
        endurancePool: { value: 0, maximum: 100, updatedAt: 0, unitsPerSecond: 0 },
        starts: [],
        grants: 0
      }),
      // Select only the resource and entitlement observations used by these service contracts.
      project: ({ profession }) => ({
        energy: profession.core.energy,
        endurancePool: profession.core.endurancePool,
        grants: profession.core.grants
      })
    },
    modifiers,
    hooks: {
      onCastStart(runtime, activation) {
        runtime.profession.core.starts.push([activation.skill.id, runtime.time]);
      },
      ...hooks
    }
  });
  return defineNativeProfession({ id: 'live', name: 'Live', modules: [core] });
}

function run(rotation, options = {}, profession = native()) {
  return observeGw2Runtime({
    profession: profession.runtimeFor({ specialization: 'Core' }),
    config,
    rotation,
    ...options
  });
}

function hit(at, extra = {}) {
  return {
    type: 'damage',
    at,
    source: 'live',
    sourceId: 991001,
    skillId: 991001,
    skillName: 'Hit',
    actorType: 'player',
    coefficient: 1,
    forceCrit: true,
    weaponStrengthProfileId: 'weapon.sword',
    ...extra
  };
}

// Authored ownership survives materialization; preparation stamps packets before derived mechanics inspect them.
test('live event preparation preserves authored ownership and feeds derived combo packets', () => {
  const profession = native({
    modifyEffects(_runtime, _cast, effects) {
      return effects.map((effect) => ({
        ...effect,
        actorType: 'effect',
        ownerActorType: 'player',
        comboFinishers: [{ ownerId: 'live', finisherType: 'Projectile', chance: 1 }]
      }));
    },
    prepareEvent(_runtime, event) {
      return event.type === 'damage' ? { ...event, summonOwner: 'captured-owner' } : event;
    }
  });
  const result = run([cast(991005), cast(991001)], {}, profession);
  const damage = result.resolvedEvents.find((event) => event.type === 'damage');
  const combo = result.resolvedEvents.find((event) => event.type === 'combo');
  assert.equal(damage.ownerActorType, 'player');
  assert.equal(damage.summonOwner, 'captured-owner');
  assert.equal(combo.summonOwner, 'captured-owner');
});

// Native modifier history must grow with execution and exclude pending packets in both reporting modes.
test('live modifier hooks read executed history independently of report collection', () => {
  for (const output of ['detailed', 'score']) {
    const observations = [];
    const source = native(
      {
        buffPolicies: () => [{ kind: 'custom-window', maximumStacks: 1 }],
        initialize(runtime) {
          runtime.effects.emit({
            kind: 'packet',
            event: {
              type: 'buff',
              at: 1,
              source: 'live',
              sourceId: 991003,
              actorType: 'player',
              kind: 'custom-window',
              duration: 2,
              stacks: 1
            }
          });
          runtime.effects.emit({ kind: 'packet', event: hit(0.5) });
          runtime.effects.emit({ kind: 'packet', event: hit(1.5) });
        }
      },
      {
        // The rule reads only executed history, even when detailed reporting is disabled.
        modifierRules: [
          {
            id: 'executed-history',
            target: 'strikeDamage',
            operation: 'multiply',
            factor(context) {
              const applied = context.events.some((event) => event.kind === 'custom-window');
              observations.push([context.time, applied]);
              return applied ? 2 : 1;
            }
          }
        ]
      }
    ).runtimeFor({ specialization: 'Core' });
    observeGw2Runtime({ profession: source, config, rotation: [wait(2000)], output });
    assert.deepEqual(observations, [
      [0.52, false],
      [1.52, true]
    ]);
  }
});

// Selection reuses normalized traits at each boundary while readiness follows the selected skill's cooldown.
test('native skill selection preserves trait identity while waiting for the selected action recharge', () => {
  let owner;
  let selections = 0;
  const profession = native({
    initialize(runtime) {
      owner = runtime;
      runtime.cooldownController.setReadyAt(991002, 10);
      runtime.cooldownController.setReadyAt(991003, 2);
      runtime.schedule('transform', 1);
    },
    modifySkillId(context, id) {
      selections++;
      return id === 991001 ? (context.hasTrait('test.variant') ? 991003 : 991002) : id;
    },
    tasks: {
      transform: (runtime) => {
        runtime.profession.core.grants = 1;
      }
    }
  });
  const result = run(['Hit'], { config: { ...config, selectedTraitIds: ['test.variant'] } }, profession);
  assert.deepEqual(result.warnings, []);
  assert.ok(selections > 1);
  assert.deepEqual(owner.profession.core.starts, [[991003, 2]]);
  assert.equal(owner.cooldownController.readyAt(991002), 10);
  assert.equal(result.totalDamage, 0);
  assert.ok(result.events.some((event) => event.type === 'buff' && event.kind === 'might' && event.at === 2));
});

test('native field selection composes before cast-start mutations and registers one captured field', () => {
  const order = [];
  const core = defineNativeModule({
    id: 'Core',
    data: {
      skills: [
        {
          id: 991099,
          name: 'Field',
          castTimeMs: 1000,
          effects: [],
          comboFields: [{ ownerId: 'native', fieldType: 'Fire', duration: 1, startAnchor: 'castEnd' }]
        }
      ]
    },
    state: {
      create: () => ({ duration: 2 }),
      // Observe the mutation separately from the field duration captured at acceptance.
      project: ({ profession }) => ({ duration: profession.core.duration })
    },
    hooks: {
      modifyComboFields(runtime, _cast, fields) {
        order.push('Core');
        return fields.map((field) => ({ ...field, duration: runtime.profession.core.duration }));
      },
      onCastStart(runtime) {
        runtime.profession.core.duration = 99;
      }
    }
  });
  const elite = defineNativeModule({
    id: 'Elite',
    data: {},
    state: { create: () => ({}) },
    hooks: {
      modifyComboFields(_runtime, _cast, fields) {
        order.push('Elite');
        return fields.map((field) => ({ ...field, duration: field.duration * 3 }));
      }
    }
  });
  const profession = defineNativeProfession({ id: 'native', name: 'Native', modules: [core, elite] });
  const result = observeGw2Runtime({
    profession: profession.runtimeFor({ specialization: 'Elite' }),
    config: { ...config, specialization: 'Elite' },
    rotation: ['Field']
  });
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(order, ['Core', 'Elite']);
  const fields = result.events.filter((event) => event.type === 'combo_field');
  assert.equal(fields.length, 1);
  assert.equal(fields[0].at, 1);
  assert.equal(fields[0].expiresAt, 7);
  assert.equal(result.planningState.profession.duration, 99);
});

test('native hook composition creates each selected state once and supports data-only modules', () => {
  const creates = [];
  const core = defineNativeModule({
    id: 'Core',
    data: {},
    state: {
      create() {
        creates.push('Core');
        return { value: 1 };
      },
      // Only Core publishes an observation; the selected elite can keep all of its state private.
      project: ({ profession }) => ({ value: profession.core.value })
    },
    hooks: {}
  });
  const elite = defineNativeModule({
    id: 'Elite',
    data: {},
    state: {
      create() {
        creates.push('Elite');
        return { bonus: 2 };
      }
    },
    hooks: {
      initialize(runtime) {
        runtime.profession.core.value += runtime.profession.specialization.state.bonus;
      }
    }
  });
  const profession = defineNativeProfession({ id: 'native', name: 'Native', modules: [core, elite] });
  const result = observeGw2Runtime({
    profession: profession.runtimeFor({ specialization: 'Elite' }),
    config,
    rotation: []
  });
  assert.deepEqual(creates, ['Core', 'Elite']);
  assert.equal(result.planningState.profession.value, 3);
  const unconverted = defineNativeModule({ id: 'Core', data: {}, state: { create: () => ({}) } });
  assert.doesNotThrow(() =>
    defineNativeProfession({ id: 'data-only', name: 'Data only', modules: [unconverted] }).runtimeFor({})
  );
  assert.throws(
    () => defineNativeModule({ id: 'Core', data: {}, state: { create: () => ({}), resolver: () => ({}) } }),
    /Unsupported native state field/
  );
});

// Both completion hooks observe the accepted declarative anchor and its committed cooldown work.
test('declarative recharge anchors govern cooldown eligibility and composed completion hooks', () => {
  const completions = [];
  const module = (id) =>
    defineNativeModule({
      id,
      data:
        id === 'Core'
          ? {
              skills: skills.map((skill) =>
                skill.id === 991002 ? { ...skill, rechargeAnchor: 'beforeCastEnd', rechargeOffsetMs: 500 } : skill
              ),
              weapons: ['Sword']
            }
          : {},
      state: { create: () => ({}) },
      hooks: {
        onCastCommit(runtime, cast) {
          completions.push([
            id,
            cast.rechargeStart,
            runtime.cooldownController.rechargeFor(cast.skill.id).workAnchorAt
          ]);
        }
      }
    });
  const profession = defineNativeProfession({
    id: 'anchor',
    name: 'Anchor',
    modules: [module('Core'), module('Elite')]
  });
  const runtime = profession.runtimeFor({ specialization: 'Elite' });
  const result = observeGw2Runtime({ profession: runtime, config, rotation: [cast(991002), cast(991002)] });
  assert.deepEqual(result.warnings, []);
  assert.equal(result.steps[1].start, 2120);
  assert.deepEqual(completions, [
    ['Core', 0.52, 0.52],
    ['Elite', 0.52, 0.52],
    ['Core', 2.64, 2.64],
    ['Elite', 2.64, 2.64]
  ]);
});

test('live public projections observe planning after death without exposing controllers or mutable report state', () => {
  let owner;
  let projections = 0;
  const core = defineNativeModule({
    id: 'Core',
    data: { skills: skills },
    state: {
      create: () => ({ uses: 0, hits: 0, privateGeneration: 1 }),
      project(input) {
        projections++;
        for (const key of ['schedulerState', 'schedulerContext', 'queue', 'query']) assert.equal(key in input, false);
        assert.equal(input.time, 3.6);
        assert.equal(input.catalog.skillsById.get(991002).name, 'Channel');
        assert.equal(input.config.target.health, 1);
        return { counts: { uses: input.profession.core.uses, hits: input.profession.core.hits } };
      }
    },
    hooks: {
      initialize(runtime) {
        owner = runtime;
      },
      onCastStart(runtime) {
        runtime.profession.core.uses++;
      },
      reactions: {
        'damage.resolved'(runtime) {
          runtime.profession.core.hits++;
        }
      }
    }
  });
  const profession = defineNativeProfession({ id: 'projection', name: 'Projection', modules: [core] });
  const options = { config: { ...config, target: { ...config.target, health: 1 } } };
  const rotation = [cast(991002), cast(991002)];
  const result = run(rotation, options, profession);
  // Planning includes self commands after death; combat counters stop when the target dies.
  assert.deepEqual(result.planningState.profession.counts, { uses: 2, hits: 1 });
  assert.equal(result.planningState.cooldownsBySkillId[991002].readyAtMs, 5200);
  assert.equal('privateGeneration' in result.planningState.profession, false);
  result.planningState.profession.counts.uses = 999;
  assert.equal(owner.profession.core.uses, 2);
  const score = run(rotation, { ...options, output: 'score' }, profession);
  assert.equal(projections, 1);
  assert.equal(score.totalDamage, result.totalDamage);
});

test('critical sigils and Mistburn claim only actual eligible effects, identically in score mode', () => {
  const options = { config: { ...config, relic: 'Mistburn', sigilSets: [{ names: ['Air', 'Air'] }] } };
  const rotation = [cast(991003), cast(991003), cast(991001), cast(991001), wait(1000)];
  const detailed = run(rotation, options);
  assert.equal(
    detailed.resolvedEvents.filter((event) => event.type === 'damage' && event.sourceId === `sigil.${SIGIL_IDS.AIR}`)
      .length,
    1
  );
  assert.equal(
    detailed.resolvedEvents.filter((event) => event.type === 'buff' && event.sourceId === `relic.${RELIC_IDS.MISTBURN}`)
      .length,
    1
  );
  const score = run(rotation, { ...options, output: 'score' });
  assert.equal(detailed.totalDamage, score.totalDamage);
  assert.equal(detailed.dps, score.dps);
  const missed = run([{ ...cast(991001), offTarget: true }, wait(1000)], options);
  assert.equal(missed.totalDamage, 0);
  assert.equal(missed.procSteps.length, 0);
});

test('Doom survives an off-target hit and is consumed once by the next actual hit', () => {
  const profession = native({
    initialize(runtime) {
      runtime.effects.emit({
        kind: 'packet',
        event: { type: 'weapon_set', at: 0, weaponSet: 2, source: 'live', sourceId: 'swap', actorType: 'player' }
      });
      runtime.effects.emit({ kind: 'packet', event: hit(0.1, { offTarget: true }) });
      runtime.effects.emit({ kind: 'packet', event: hit(0.2) });
      runtime.effects.emit({ kind: 'packet', event: hit(0.3) });
    }
  });
  const result = run(
    [wait(1500)],
    { combatStartTime: 0, config: { ...config, sigilSets: [{ names: [] }, { names: ['Doom'] }] } },
    profession
  );
  const poison = result.resolvedEvents.filter(
    (event) => event.type === 'condition' && event.sourceId === `sigil.${SIGIL_IDS.DOOM}`
  );
  // The pending charge funds one three-stack application only after an accepted hit.
  assert.equal(
    poison.reduce((sum, event) => sum + event.stacks, 0),
    3
  );
  assert.ok(poison.every((event) => event.at === 0.2));
});

test('resource grants, capacity limits and recovery use the one live pool at readiness boundaries', () => {
  const profession = native({
    resources: {
      energy: {
        kind: 'continuous',
        state: (runtime) => runtime.profession.core.energy,
        maximum: () => 5,
        initial: () => 0,
        recovery: () => 1
      }
    },
    initialize(runtime) {
      runtime.schedule('grant', 0.5);
    },
    tasks: {
      grant(runtime) {
        runtime.resourceController.grant('energy', 100);
      }
    },
    availability(runtime, skill) {
      if (skill.id !== 991007) return { ready: true };

      const readyAt = runtime.resourceController.readyAt('energy', 5);
      return readyAt === runtime.time
        ? { ready: true }
        : { ready: false, retryAt: readyAt, reason: 'Recovering energy', code: 'energy' };
    },
    onCastStart(runtime, activation) {
      if (activation.skill.id === 991007) runtime.resourceController.spend('energy', 5);
    }
  });
  const result = run([cast(991007)], {}, profession);
  assert.equal(result.rotationEndTime, 0.52);
  assert.equal(result.planningState.profession.energy.value, 0);
  assert.throws(
    () =>
      run(
        [],
        {},
        native({
          resources: {
            energy: {
              kind: 'continuous',
              state: (runtime) => runtime.profession.core.energy,
              maximum: () => 5,
              initial: () => 0,
              recovery: () => 0
            }
          },
          initialize(runtime) {
            runtime.resourceController.grant('energy', NaN);
          }
        })
      ),
    /finite and non-negative/
  );
});

test('discrete resource grants preserve a running cadence through overflow and later spending', () => {
  const seen = [];
  const profession = native({
    resources: {
      tomePages: {
        kind: 'discrete',
        state: (runtime) => runtime.profession.core.pages,
        maximum: () => 2,
        initial: () => 2,
        recovery: () => ({ interval: 1, amount: 1, start: 'first-spend' })
      }
    },
    initialize(runtime) {
      runtime.resourceController.spend('tomePages', 1);
      runtime.schedule('overflow', 0.5);
      runtime.schedule('read', 1);
    },
    tasks: {
      overflow(runtime) {
        runtime.resourceController.grant('tomePages', 10);
        runtime.resourceController.spend('tomePages', 1);
      },
      read(runtime) {
        seen.push(runtime.resourceController.value('tomePages'));
      }
    }
  });
  run([wait(1000)], {}, profession);
  assert.deepEqual(seen, [2]);
});

test('Energy sigils restore the selected endurance pool after actual Vigor recovery', () => {
  const profession = native({
    endurance: {
      state: (runtime) => runtime.profession.core.endurancePool,
      maximum: () => 100,
      regenerationRate: (_runtime, vigor) => (vigor ? 10 : 5)
    },
    initialize(runtime) {
      runtime.endurance.spend(100);
      runtime.effects.emit({
        kind: 'packet',
        event: {
          type: 'buff',
          kind: 'vigor',
          at: 1,
          duration: 10,
          stacks: 1,
          source: 'live',
          sourceId: 'vigor',
          actorType: 'player'
        }
      });
      runtime.effects.emit({
        kind: 'packet',
        event: { type: 'weapon_set', at: 2, weaponSet: 2, source: 'live', sourceId: 'swap', actorType: 'player' }
      });
    }
  });
  const result = run(
    [wait(2000)],
    { combatStartTime: 0, config: { ...config, sigilSets: [{ names: [] }, { names: ['Energy'] }] } },
    profession
  );
  assert.equal(result.planningState.profession.endurancePool.value, 65);
});

test('live endurance initializes at the selected profession capacity', () => {
  for (const maximum of [100, 150]) {
    const profession = native({
      endurance: {
        state: (runtime) => runtime.profession.core.endurancePool,
        maximum: () => maximum,
        regenerationRate: () => 0
      }
    });
    const result = run([wait(100)], { config }, profession);
    assert.equal(result.planningState.profession.endurancePool.value, maximum);
  }
});

test('live combo fields bind at the finisher boundary and actual outcomes trigger relics once', () => {
  const rotation = [cast(991005), cast(991006), wait(1000)];
  const detailed = run(rotation, { config: { ...config, relic: 'Visionary' } });
  assert.equal(detailed.events.filter((event) => event.type === 'combo').length, 1);
  assert.ok(detailed.resolvedEvents.some((event) => event.type === 'buff' && event.kind === 'might'));
  assert.equal(detailed.procSteps.filter((proc) => proc.skill === 'Relic of the Visionary').length, 1);
  assert.deepEqual(detailed.warnings, []);
  const score = run(rotation, { output: 'score', config: { ...config, relic: 'Visionary' } });
  assert.equal(detailed.totalDamage, score.totalDamage);
  const expired = run([cast(991005), wait(2000), cast(991006)]);
  assert.equal(expired.events.filter((event) => event.type === 'combo').length, 0);
});

test('missed and precombat impacts retain self combos while their hostile outcomes remain excluded', () => {
  // A finisher is a field interaction, so target eligibility applies to each outcome rather than the attempt.
  for (const precombat of [false, true]) {
    for (const finisherType of ['Blast', 'Projectile']) {
      for (const output of ['detailed', 'score']) {
        let owner;
        const profession = native({
          initialize(runtime) {
            owner = runtime;
            runtime.effects.emit({
              kind: 'packet',
              event: {
                type: 'combo_field',
                ownerActorType: 'player',
                at: 0,
                source: 'live',
                sourceId: 'fixture-field',
                actorType: 'player',
                fieldId: 'field',
                ownerId: 'live',
                fieldType: 'Fire',
                expiresAt: 3
              }
            });
            runtime.effects.emit({
              kind: 'packet',
              event: hit(1, { offTarget: !precombat, comboFinishers: [{ ownerId: 'live', finisherType, chance: 1 }] })
            });
          }
        });
        const result = run([wait(2000), ...(precombat ? [{ type: 'combat-start' }] : [])], { output }, profession);
        assert.equal(result.totalDamage, 0);
        assert.equal(owner.combat.boonApplications('might').length > 0, finisherType === 'Blast');

        if (output === 'detailed')
          assert.equal(
            result.resolvedEvents.some((event) => event.type === 'condition' || event.type === 'damage'),
            false
          );
      }
    }
  }
});

test('Fireworks eligibility uses inferred profession weapon strength in detailed and score execution', () => {
  // The materialized strike has no explicit profile override; the hit resolver supplies the selected profile.
  for (const output of ['detailed', 'score']) {
    const result = run([cast(991013)], { output, config: { ...config, relic: 'Fireworks' } }, native({}));
    assert.equal(observedRuntime(result).liveEffects.queries.buffApplications('relic-fireworks').at(-1).expiresAt, 6);
    assert.ok(result.totalDamage > 0);
  }
});

test('cast variant descriptions capture acceptance state before later actions mutate it', () => {
  const result = run(
    [cast(991001), cast(991001)],
    {},
    native({
      castDetail(context) {
        return `Variant: ${context.readProfessionState().core.grants}`;
      },
      onCastStart(runtime) {
        runtime.profession.core.grants++;
      }
    })
  );
  assert.deepEqual(
    result.steps.map((step) => step.detail),
    ['Variant: 0', 'Variant: 1']
  );
  assert.deepEqual(
    result.events.filter((event) => event.type === 'action').map((event) => event.detail),
    ['Variant: 0', 'Variant: 1']
  );
});

// The saved assumption is a real initial field, including its documented precedence over overlapping authored fields.
test('a permanent combo field exists before the first finisher and retains one owner through later casts', () => {
  const options = { config: { ...config, professionAssumptions: { permanentComboField: 'Ice' } } };
  const result = run([cast(991006), cast(991005), cast(991006)], options);
  const assumed = result.events.filter(
    (event) => event.type === 'combo_field' && event.sourceId === 'assumption.permanent-combo-field'
  );
  assert.equal(assumed.length, 1);
  assert.equal(assumed[0].at, 0);
  assert.equal(assumed[0].ownerId, 'live');
  assert.deepEqual(
    result.events.filter((event) => event.type === 'combo').map((event) => event.fieldType),
    ['Ice', 'Ice']
  );
  assert.deepEqual(result.warnings, []);
  assert.equal(
    run([cast(991006)]).events.some((event) => event.type === 'combo'),
    false
  );
});

test('Peitha effects wait for impact and cannot leak beyond the observation window', () => {
  const options = { config: { ...config, relic: 'Peitha' } };
  const short = run([cast(991004)], options);
  assert.equal(short.resolvedEvents.filter((event) => event.type === 'condition').length, 0);
  assert.equal(observedRuntime(short).liveEffects.queries.buffApplications('relic-peitha').length > 0, false);
  const observed = run([cast(991004), wait(1500)], options);
  assert.equal(observed.resolvedEvents.find((event) => event.type === 'condition').at, 0.24);
  assert.ok(observed.conditionDamage > 0);
  const buff = observed.events.find((event) => event.type === 'buff' && event.kind === 'relic-peitha');
  assert.equal(buff.at, observed.resolvedEvents.find((event) => event.type === 'condition').at);
  assert.equal(buff.duration, 4);
});

// Landed grants amplify strikes through removal; pending refreshes cannot fill the gap after expiry.
test('Peitha preserves expiry-boundary damage without extending buff lifetimes or applying pending refreshes', () => {
  const times = [0, 0.2, 0.24, 4.04, 4.2, 4.24, 4.28, 5, 5.04, 9, 9.04, 9.08];
  const active = [false, false, true, true, true, false, false, false, true, true, false, false];
  const amplified = [false, false, true, true, true, true, false, false, true, true, true, false];
  const profession = native({
    initialize(runtime) {
      runtime.effects.emit({ kind: 'packet', event: { ...hit(0.24), priority: -10 } });
      for (const at of times) runtime.effects.emit({ kind: 'packet', event: { ...hit(at), priority: 10 } });
    }
  });
  const totals = [];
  for (const output of ['detailed', 'score']) {
    const result = run(
      [cast(991004), wait(3999), cast(991004), wait(1), cast(991014), wait(1), cast(991014), wait(5039)],
      {
        output,
        config: {
          ...config,
          relic: 'Peitha',
          attributeInputs: baseAttributeInputs({
            ...config.attributeInputs?.weaponSets[0].commonTotals,
            concentration: 1500
          })
        }
      },
      profession
    );
    assert.deepEqual(result.warnings, []);
    const runtime = observedRuntime(result);
    assert.deepEqual(
      runtime.liveEffects.queries.buffApplications('relic-peitha').map(({ at, expiresAt }) => [at, expiresAt]),
      [
        [0.24, 4.24],
        [5.04, 9.04]
      ]
    );
    totals.push(result.totalDamage);

    if (output !== 'detailed') continue;

    const hits = result.resolvedEvents.filter((event) => event.type === 'damage' && event.priority === 10);
    assert.equal(
      result.resolvedEvents.find((event) => event.type === 'damage' && event.priority === -10).damage,
      hits.find((event) => event.at === 0.24).damage
    );
    assert.deepEqual(
      hits.map((event) => event.damage > hits[0].damage),
      amplified
    );
    const track = result.effectReport.tracks.find((entry) => entry.kind === 'relic-peitha');
    assert.ok(track);
    assert.equal(track.recipient, 'self');
    assert.deepEqual(
      times.map((at) => effectStateAt(result.effectReport, track, at).count > 0),
      active
    );
    const buff = result.events.find((event) => event.type === 'buff' && event.kind === 'relic-peitha');
    const torment = result.events.find(
      (event) => event.type === 'condition' && event.sourceId === `relic.${RELIC_IDS.PEITHA}`
    );
    const proc = result.events.find((event) => event.eventOrder === buff.parentEventOrder);
    assert.equal(proc.type, 'proc');
    assert.equal(torment.parentEventOrder, proc.eventOrder);
    const rows = simulationEventLogRows(result);
    const row = rows.find((entry) => entry.id === `event:${torment.eventOrder}`);
    assert.equal(row.parentId, `event:${proc.eventOrder}`);
  }

  assert.equal(totals[0], totals[1]);
});

// Explicit combat entry clamps both halves of a precombat proc to the same accepted impact.
test('Peitha precombat impacts cannot preload Torment or the damage buff', () => {
  const result = run([cast(991004), wait(2000)], { config: { ...config, relic: 'Peitha' }, combatStartTime: 1 });
  const runtime = observedRuntime(result);
  const buffs = runtime.liveEffects.queries.buffApplications('relic-peitha');
  assert.deepEqual(
    buffs.map(({ at, expiresAt }) => [at, expiresAt]),
    [[1, 5]]
  );
  const conditions = result.resolvedEvents.filter((event) => event.type === 'condition');
  assert.equal(
    conditions.reduce((sum, event) => sum + event.stacks, 0),
    2
  );
  assert.ok(conditions.every((event) => event.condition === 'Torment' && event.at === buffs[0].at));
});

test('recharge entitlements are reserved once at acceptance and completion observes actual cooldown state', () => {
  const calls = [];
  const profession = native({
    reserveRecharge(runtime, skill, work) {
      calls.push(['reserve', runtime.time]);
      runtime.profession.core.grants++;
      return skill.id === 991002 ? work / 2 : work;
    },
    onCastCommit(runtime, activation) {
      if (activation.skill.id === 991002)
        calls.push(['complete', runtime.time, runtime.cooldownController.readyAt(activation.skill.id)]);
    }
  });
  const result = run([cast(991002), cast(991002)], {}, profession);
  assert.deepEqual(calls, [
    ['reserve', 0],
    ['complete', 1, 1.8],
    ['reserve', 1.8],
    ['complete', 2.8, 3.6]
  ]);
  assert.equal(result.planningState.profession.grants, 2);
});

test('rejected and cancelled commands preserve recharge entitlements', () => {
  // Only accepted casts that commit may consume an entitlement; retries and cancellations leave it available.
  const profession = native({
    availability(_runtime, skill) {
      return skill.id === 991007 ? { ready: false, reason: 'Blocked fixture' } : { ready: true };
    },
    reserveRecharge(runtime, _skill, work) {
      runtime.profession.core.grants++;
      return work;
    }
  });
  const result = run([cast(991007), { ...cast(991002), interruptAfterMs: 100 }], {}, profession);
  assert.equal(result.planningState.profession.grants, 0);
  assert.equal(result.warnings.length, 1);
});

// Only the committed cut spends the skill, so the recast after an early cut starts immediately.
test('a cast cut before it commits leaves its recharge and ammunition untouched', () => {
  for (const ammo of [undefined, 1]) {
    for (const [interruptAfterMs, ready] of [
      [400, true],
      [800, false]
    ]) {
      const core = defineNativeModule({
        id: 'Core',
        data: {
          skills: skills.map((skill) =>
            skill.id === 991002 ? { ...skill, cooldown: 20, ammo, interruptCommitMs: 800 } : skill
          ),
          weapons: ['Sword']
        },
        state: { create: () => ({}) }
      });
      const result = observeGw2Runtime({
        profession: defineNativeProfession({ id: 'cut', name: 'Cut', modules: [core] }).runtimeFor({
          specialization: 'Core'
        }),
        config,
        rotation: [{ ...cast(991002), interruptAfterMs }, cast(991002)]
      });
      const [cut, recast] = result.steps;
      assert.equal(recast.start === cut.end, ready);
    }
  }
});

test('score mode retains execution facts for queries while omitting presentation collections', () => {
  const context = observedRuntime(run([cast(991003), cast(991001), wait(1000)], { output: 'score' }));
  assert.ok(context.history.some((event) => event.type === 'buff'));
  assert.equal(context.damageRecorder, null);
  assert.equal('breakdown' in context, false);
  assert.equal(context.resolved.length, 0);
  assert.equal(context.steps.length, 0);
});

// These boundary cases catch future-state leakage and repeated claims without relying on saved rotations.
test('boon duration snapshots the weapon set at application, and history excludes pending buffs', () => {
  const observed = [];
  const profession = native({
    initialize(runtime) {
      runtime.effects.emit({
        kind: 'packet',
        event: { type: 'weapon_set', at: 0.5, weaponSet: 2, source: 'live', sourceId: 'swap', actorType: 'player' }
      });
      runtime.schedule('inspect', 0.75);
    },
    tasks: {
      inspect(runtime) {
        observed.push(runtime.combat.activeBoonStacks('might', runtime.time, 25));
      }
    }
  });
  const result = run(
    [cast(991009)],
    {
      config: {
        ...config,
        attributeInputs: baseAttributeInputs({ ...{}, ...{ concentration: 0 } }, { ...{}, ...{ concentration: 1500 } })
      }
    },
    profession
  );
  assert.deepEqual(observed, [0]);
  assert.equal(result.resolvedEvents.find((event) => event.type === 'buff' && event.kind === 'might').duration, 4);
});

test('live cooldown queries observe completion and reset, and reject a future clock', () => {
  // Inspect the engine's timeline adapter at the original hook boundaries, including future-clock rejection.
  let owner;
  const seen = [];
  const profession = native({
    onCastCommit(runtime, activation) {
      if (activation.skill.id === 991002) seen.push(owner.query.timeline.skillOnCooldownAt(991002, runtime.time));
    },
    onCastStart(runtime, activation) {
      if (activation.skill.id === 991001) {
        seen.push(owner.query.timeline.skillOnCooldownAt(991002, runtime.time));
        assert.throws(() => owner.query.timeline.skillOnCooldownAt(991002, runtime.time + 1), /current clock/);
      }
    }
  });
  run(
    [cast(991002), { type: 'cooldown-reset' }, cast(991001)],
    {
      engineInitialize(runtime) {
        owner = runtime;
      }
    },
    profession
  );
  assert.deepEqual(seen, [true, false]);
});

test('Shackles claims an actual immobilize once and rejects missed applications', () => {
  const options = { config: { ...config, relic: 'Shackles' } };
  const result = run([cast(991008), cast(991008), wait(5000)], options);
  assert.equal(
    result.resolvedEvents.filter((event) => event.type === 'damage' && event.sourceId === `relic.${RELIC_IDS.SHACKLES}`)
      .length,
    1
  );
  const missed = run([{ ...cast(991008), offTarget: true }, wait(5000)], options);
  assert.equal(missed.totalDamage, 0);
  assert.equal(missed.procSteps.length, 0);
});

test('Mirage claims actual evades once per cooldown without a timeline replay', () => {
  const result = run([cast(991010), cast(991010), wait(1500)], { config: { ...config, relic: 'Mirage' } });
  assert.equal(result.procSteps.filter((proc) => proc.skill === 'Relic of the Mirage').length, 1);
  assert.ok(result.conditionDamage > 0);
});

test('slot relic buffs activate at completion or delayed arrival and survive an authored precast swap', () => {
  const director = run([cast(991011), cast(991001)], { config: { ...config, relic: 'Director' } });
  assert.equal(director.procSteps.find((proc) => proc.skill === 'Relic of the Director').start, 1000);
  const early = run([cast(991012)], { config: { ...config, relic: 'Mount Balrior' } });
  assert.equal(early.procSteps.length, 0);
  const arrived = run([cast(991012), wait(1000)], { config: { ...config, relic: 'Mount Balrior' } });
  assert.equal(arrived.procSteps.find((proc) => proc.skill === 'Relic of Mount Balrior').start, 2000);
  const prepared = run([{ type: 'precast', relic: 'Director' }, { type: 'combat-start' }, cast(991001)], {
    config: { ...config, relic: 'Thief' }
  });
  assert.equal(prepared.procSteps.filter((proc) => proc.skill === 'Relic of the Director').length, 1);
});

test('an accepted control opener establishes combat for sigils before the first damage payout', () => {
  const profession = native({
    initialize(runtime) {
      runtime.effects.emit({
        kind: 'packet',
        event: { type: 'control', at: 0, source: 'live', sourceId: 'control', actorType: 'player', controlKind: 'stun' }
      });
    }
  });
  const result = run(
    [cast(991001), wait(1000)],
    { config: { ...config, sigilSets: [{ names: ['Severance'] }] } },
    profession
  );
  assert.equal(result.procSteps.filter((proc) => proc.skill === 'Sigil of Severance').length, 1);
});

// Fear is a condition; disable-triggered equipment still observes accepted stacks without a control dispatch.
test('accepted Fear triggers disable equipment through condition applications', () => {
  for (const relic of ['Claw', 'Agony', 'Akeem']) {
    for (const offTarget of [false, true]) {
      let controls = 0;
      const profession = native({
        initialize(runtime) {
          for (const [condition, stacks] of [
            ['Torment', 5],
            ['Fear', 1]
          ]) {
            runtime.effects.emit({
              kind: 'packet',
              event: {
                type: 'condition',
                at: 0,
                source: 'live',
                sourceId: condition,
                actorType: 'player',
                condition,
                stacks,
                duration: 2,
                offTarget
              }
            });
          }
        },
        reactions: {
          'control.resolved': () => {
            controls += 1;
          }
        }
      });
      const result = run(
        [cast(991001), wait(1000)],
        { config: { ...config, relic, sigilSets: [{ names: ['Severance'] }] } },
        profession
      );
      assert.equal(controls, 0);
      assert.equal(result.procSteps.filter((proc) => proc.skill === 'Sigil of Severance').length, offTarget ? 0 : 1);
      const label = relic === 'Claw' ? 'Relic of the Claw' : `Relic of ${relic}`;
      assert.equal(result.procSteps.filter((proc) => proc.skill === label).length, offTarget ? 0 : 1);
    }
  }
});

test('precombat control notifications cannot start live producers before an explicit combat boundary', () => {
  // Both authored markers and inherited preview boundaries must anchor producers at combat entry.
  for (const inherited of [false, true]) {
    const starts = [];
    const profession = native({
      initialize(runtime) {
        runtime.effects.emit({
          kind: 'packet',
          event: {
            type: 'control',
            at: 0,
            source: 'live',
            sourceId: 'control',
            actorType: 'player',
            controlKind: 'stun'
          }
        });
      },
      onCombatStart(runtime) {
        starts.push(runtime.time);
      }
    });
    const rotation = [wait(1000), ...(inherited ? [] : [{ type: 'combat-start' }]), cast(991001)];
    const result = run(rotation, inherited ? { combatStartTime: 1 } : {}, profession);
    assert.deepEqual(starts, [1]);
    assert.equal(
      result.events.some((event) => event.type === 'control' && event.at === 0),
      true
    );
  }
});

test('seeded equipment and combo execution produces identical detailed and score totals', () => {
  const rotation = [cast(991005), cast(991006), cast(991001), wait(4000), cast(991001), wait(1000)];
  const options = {
    config: {
      ...config,
      randomness: { mode: 'seeded', seed: 77 },
      relic: 'Visionary',
      sigilSets: [{ names: ['Air', 'Earth'] }]
    }
  };
  const detailed = run(rotation, options);
  const score = run(rotation, { ...options, output: 'score' });
  assert.equal(detailed.totalDamage, score.totalDamage);
  assert.equal(detailed.conditionDamage, score.conditionDamage);
  assert.equal(detailed.dps, score.dps);
});

test('Aristocracy records one actual stack claim and Brawler respects a pending combat marker', () => {
  const source = { source: 'live', sourceId: 'test', actorType: 'player', skillName: 'Test' };
  const aristocracy = native({
    initialize(runtime) {
      for (const at of [0, 0, 1.04])
        runtime.effects.emit({
          kind: 'packet',
          event: { ...source, type: 'condition', condition: 'Weakness', stacks: 1, duration: 2, at }
        });
    }
  });
  const stacks = run([wait(1500)], { config: { ...config, relic: 'Aristocracy' } }, aristocracy);
  assert.deepEqual(
    stacks.procSteps.map((proc) => proc.effectState.stacks),
    [1, 2]
  );
  const brawler = native({
    initialize(runtime) {
      runtime.effects.emit({
        kind: 'packet',
        event: { ...source, type: 'buff', kind: 'protection', duration: 2, stacks: 1, at: 0 }
      });
    }
  });
  const rotation = [wait(1000), { type: 'combat-start' }, cast(991001)];
  assert.equal(run(rotation, { config: { ...config, relic: 'Brawler' } }, brawler).procSteps.length, 0);
  assert.equal(
    run([{ type: 'precast', relic: 'Brawler' }, ...rotation], { config: { ...config, relic: 'Brawler' } }, brawler)
      .procSteps.length,
    1
  );
});

// JavaScript mechanics receive the same restricted operations promised by the author types.
test('mechanic capabilities exclude cast-only recharge commands and unused query metadata', () => {
  let observed = false;
  run(
    [],
    {},
    native({
      initialize(context) {
        observed = true;
        for (const name of ['resetAll', 'spendAmmo', 'setAmmoLockout', 'queries', 'mechanics'])
          assert.equal(name in context.cooldownController, false);
        for (const name of ['combatStartTime', 'hasExplicitCombatStart', 'procs'])
          assert.equal(name in context.queries, false);
        for (const combat of [context.combat, context.queries.combat]) {
          for (const name of ['timeline', 'targetHealthLoss']) assert.equal(name in combat, false);
          assert.equal(combat.targetHealthBelow(0.5), false);
        }

        for (const view of [
          context.queries.combat,
          context.queries.cooldownController,
          context.queries.castController,
          context.queries.resourceController,
          context.queries.endurance,
          context.queries.autoattackController,
          context.autoattackController,
          context.effectReactions
        ]) {
          assert.equal(Object.isFrozen(view), true);
          for (const name of [
            'runtime',
            'queue',
            'schedule',
            'queries',
            'mechanics',
            'dispatch',
            'advance',
            'snapshot'
          ])
            assert.equal(name in view, false, name);
        }

        for (const name of ['retireCompanion', 'reviseBuffExpiry', 'warn', 'allocateEffectActivation'])
          assert.equal(name in context.queries.combat, false);
        for (const name of ['isOnCooldown', 'setReadyAt', 'ensureAmmo', 'resetAll'])
          assert.equal(name in context.queries.cooldownController, false);
        assert.equal('reset' in context.queries.autoattackController, false);
        assert.equal('lockInputUntil' in context.queries.castController, false);
        assert.equal('spend' in context.queries.resourceController, false);
        assert.equal('grant' in context.queries.endurance, false);

        // Mechanic views share live engagement queries without acquiring transition authority.
        assert.equal(context.engagement, context.queries.engagement);
        assert.equal(Object.isFrozen(context.engagement), true);
        assert.equal('acceptEntry' in context.engagement, false);
        context.cooldownController.setReadyAt(991001, 2);
        assert.equal(context.queries.cooldownController.readyAt(991001), 2);
        assert.equal(Object.isFrozen(context.cooldownController), true);
      }
    })
  );
  assert.equal(observed, true);
});

// Captured queries resolve current owners and policies, even after the engine or a mechanic replaces live state.
test('retained resource and endurance capabilities follow controller and profession replacement', () => {
  const runtime = observedRuntime(run([]));
  const queries = runtime.mechanicQueries;
  const resources = queries.resourceController;
  const endurance = queries.endurance;
  const makeResources = (initial) => {
    const controller = createResourceController({
      clock: runtime,
      context: () => runtime.mechanics,
      policies: {
        energy: {
          kind: 'continuous',
          state: (context) => context.profession.core.energy,
          maximum: () => 100,
          initial: () => initial,
          recovery: () => 0
        }
      },
      depletion: {
        synchronize() {
          assert.fail('No depletion policy is declared.');
        }
      }
    });
    controller.initialize();
    return controller;
  };

  runtime.resourceController = makeResources(3);
  assert.equal(resources.value('energy'), 3);
  runtime.resourceController = makeResources(7);
  assert.equal(resources.value('energy'), 7);
  const makeEndurance = (maximum) =>
    createEnduranceController({
      clock: runtime,
      context: () => runtime.mechanics,
      policy: {
        state: (context) => context.profession.core.endurancePool,
        maximum: () => maximum,
        regenerationRate: () => 0
      },
      intervals: (start, end) => [{ start, end, rate: 0 }]
    });
  runtime.endurance = makeEndurance(50);
  assert.equal(endurance.readyAt(75), null);
  runtime.endurance = makeEndurance(100);
  assert.equal(endurance.readyAt(75), 0);
  const previous = runtime.profession;
  runtime.mechanics.profession = {
    ...previous,
    core: {
      ...previous.core,
      energy: { ...previous.core.energy, value: 11 },
      endurancePool: { ...previous.core.endurancePool, value: 20 }
    }
  };
  assert.equal(queries.profession, runtime.profession);
  assert.notEqual(queries.profession, previous);
  assert.equal(resources.value('energy'), 11);
  assert.equal(endurance.readyAt(75), null);
  assert.equal(runtime.mechanics.queries, queries);
});

// Factory construction precedes cast binding; retained methods resolve the later service on each invocation.
test('cast query construction is deferred and exposes no lockout authority', () => {
  let control;
  let reads = 0;
  const queries = createCastQueries(() => {
    reads++;
    return control;
  });
  assert.equal(reads, 0);
  const makeControl = (laneEnd) => ({
    hasInFlight: (id) => id === laneEnd,
    inFlightSkillIds: function* () {
      yield laneEnd;
    },
    currentLaneEnd: () => laneEnd,
    pendingChargeRelease: () => undefined,
    lockInputUntil() {},
    setLockout() {},
    clearLockout() {}
  });
  control = makeControl(1);
  assert.equal(queries.currentLaneEnd(), 1);
  control = makeControl(2);
  assert.equal(queries.hasInFlight(2), true);
  assert.deepEqual([...queries.inFlightSkillIds()], [2]);
  assert.equal(queries.pendingChargeRelease(), undefined);
  assert.equal(Object.isFrozen(queries), true);
  for (const key of ['lockInputUntil', 'setLockout', 'clearLockout', 'control']) assert.equal(key in queries, false);
});

// Owner observations are detached values; shared restricted views reflect real mutations without permitting store edits.
test('cooldown capabilities share live state while ammunition observations cannot mutate owner storage', () => {
  const skill = { id: 1, name: 'Magazine', ammo: 2 };
  const controller = createCooldownController({ clock: { time: 0 }, rechargeDuration: () => 2, skillFor: () => skill });
  controller.mechanics.ensureAmmo(skill);
  controller.spendAmmo(skill, 0);
  const observation = controller.queries.readAmmo(skill.id);
  observation.charges = 99;
  observation.recharges[0].work = 0;
  assert.equal(controller.queries.readAmmo(skill.id).charges, 1);
  assert.equal(controller.queries.readAmmo(skill.id).recharges[0].work, 2);
  controller.mechanics.restoreAmmo(skill, 1, 0);
  assert.equal(controller.queries.readAmmo(skill.id).charges, 2);
});

// Scheduled cast callbacks nest under their real cast, then restore both parent identity and scheduling mode on failure.
test('task dispatch restores its outer causal scope when a cast handler throws', () => {
  const runtime = { time: 0 };
  const coordinator = createExecutionCoordinator(() => runtime);
  const skill = { id: 1, name: 'Canonical', effects: [{ type: 'strike', when: () => true }] };
  const cast = { id: 'cast', skill };
  const action = { type: 'action', at: 0, actorType: 'player', sourceId: 1, eventOrder: 2, activationId: 'cast' };
  const outer = { type: 'damage', at: 0, actorType: 'player', sourceId: 'outer', eventOrder: 1 };
  coordinator.recordAction(cast.id, action);
  const makeWork = createInternalWorkFactory({ has: (type) => ['runtime.task', 'runtime.cast-task'].includes(type) });
  const context = {};
  const scheduler = createRuntimeTaskScheduler({
    skillsById: new Map([[1, skill]]),
    context: () => context,
    makeWork,
    enqueueWork: coordinator.enqueueWork,
    cancelOwned: (owner) =>
      coordinator.cancelOwner(
        owner,
        () => undefined,
        () => {}
      ),
    castAction: coordinator.castAction,
    withCause: coordinator.withCause,
    tasks: {
      failing(actual, data) {
        assert.equal(actual, context);
        assert.equal(data.cast.skill, skill);
        assert.equal(coordinator.currentCause(), action);
        assert.equal(coordinator.reactionParent({ type: 'damage', actorType: 'summon', sourceId: 'pet' }), undefined);
        throw new Error('task failure');
      },
      ordinary() {
        assert.equal(coordinator.currentCause(), outer);
      }
    }
  });
  assert.equal('dispatch' in scheduler.commands, false);
  assert.equal(Object.isFrozen(scheduler.commands), true);
  scheduler.commands.scheduleForCast('failing', 0, cast, { cast: { id: 'imposter' } });
  const work = coordinator.queue.dequeue();
  coordinator.withCause(outer, () => {
    assert.throws(() => scheduler.dispatch(work), /task failure/);
    assert.equal(coordinator.currentCause(), outer);
    assert.equal(coordinator.reactionParent({ type: 'damage', actorType: 'summon', sourceId: 'pet' }), 1);
    scheduler.commands.schedule('ordinary', 0);
    scheduler.dispatch(coordinator.queue.dequeue());
  });
  assert.equal(coordinator.currentCause(), null);
});

// Policy initialization may issue host requests only after task, cast, and delivery owners are bound.
test('endurance and resource initialization observe bound capabilities in the established order', () => {
  const phases = [];
  let enduranceVisited = false;
  const result = run(
    [],
    {},
    native({
      endurance: {
        state(context) {
          if (!enduranceVisited) {
            enduranceVisited = true;
            phases.push('endurance');
            assert.equal(context.queries.castController.currentLaneEnd(), 0);
            context.schedule('policy', 0, 'endurance-task');
            context.effects.emit({
              kind: 'packet',
              event: {
                type: 'buff',
                at: 0,
                kind: 'might',
                stacks: 1,
                duration: 1,
                source: 'Policy',
                sourceId: 'policy',
                actorType: 'player'
              }
            });
          }

          return context.profession.core.endurancePool;
        },
        maximum: () => 100,
        regenerationRate: () => 0
      },
      resources: {
        energy: {
          kind: 'continuous',
          state: (context) => context.profession.core.energy,
          maximum: () => 10,
          initial(context) {
            phases.push('resource');
            assert.equal(context.queries.endurance.readyAt(100), 0);
            context.schedule('policy', 0, 'resource-task');
            return 3;
          },
          recovery: () => 0
        }
      },
      initialize(context) {
        phases.push('profession');
        assert.equal(context.queries.resourceController.value('energy'), 3);
      },
      tasks: {
        policy(_context, phase) {
          phases.push(phase);
        }
      }
    })
  );
  assert.deepEqual(phases, ['endurance', 'resource', 'profession', 'endurance-task', 'resource-task']);
  assert.deepEqual(result.warnings, []);
});
