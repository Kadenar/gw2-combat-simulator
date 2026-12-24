import assert from 'node:assert/strict';
import test from 'node:test';

import { createGw2TimelineIndex } from '#gw2/platform/combat-calculation/timeline-index.js';
import { gw2Time } from '#gw2/platform/combat/clock.js';
import { createCombatEngagement } from '#gw2/platform/combat/engagement.js';
import { createProcRegistry } from '#gw2/platform/combat/procs/registry.js';
import { createGw2ComboController } from '#gw2/platform/combos/resolution.js';
import { compileProfessionRules } from '#gw2/platform/profession-definition/trigger-rules.js';
import { createMechanicCombatServices } from '#gw2/platform/resolver/mechanic-services.js';
import { balanceProfileNumber } from '#gw2/platform/skills/balance-profiles.js';
import { SHARED_SKILL_IDS } from '#gw2/platform/skills/shared-actions.js';
import { createElementalistCoreState } from '#gw2/professions/elementalist/core/state.js';
import { ELEMENTALIST_TRAIT_IDS } from '#gw2/professions/elementalist/data/ids.js';
import { elementalistCatalog } from '#gw2/professions/elementalist/profession.js';
import { catalystState } from '#gw2/professions/elementalist/specializations/catalyst/state.js';
import { viciousEmpowerment } from '#gw2/professions/elementalist/specializations/catalyst/traits/index.js';
import { createEngineerCoreState } from '#gw2/professions/engineer/core/state.js';
import { hematicFocus } from '#gw2/professions/engineer/core/traits/firearms/index.js';
import { ENGINEER_TRAIT_IDS } from '#gw2/professions/engineer/data/ids.js';
import { engineerCatalog } from '#gw2/professions/engineer/profession.js';
import { createGuardianCoreState } from '#gw2/professions/guardian/core/state.js';
import { guardianCatalog } from '#gw2/professions/guardian/profession.js';
import { grantAshes, reactToAshesHit } from '#gw2/professions/guardian/specializations/firebrand/mechanics/ashes.js';
import { firebrandState } from '#gw2/professions/guardian/specializations/firebrand/state.js';
import { mesmerControlAccepted } from '#gw2/professions/mesmer/core/mechanics/trigger-points.js';
import { MESMER_TRAIT_IDS } from '#gw2/professions/mesmer/data/ids.js';
import { mesmerCatalog, mesmerProfession } from '#gw2/professions/mesmer/profession.js';
import {
  necromancerConditionApplied,
  necromancerStrike
} from '#gw2/professions/necromancer/core/mechanics/trigger-points.js';
import { NECROMANCER_SKILL_IDS as ID, NECROMANCER_TRAIT_IDS } from '#gw2/professions/necromancer/data/ids.js';
import { necromancerCatalog, necromancerProfession } from '#gw2/professions/necromancer/profession.js';
import { scourgeConditionApplied } from '#gw2/professions/necromancer/specializations/scourge/mechanics/trigger-points.js';
import { createRangerCoreState } from '#gw2/professions/ranger/core/state.js';
import { RANGER_TRAIT_IDS } from '#gw2/professions/ranger/data/ids.js';
import { rangerCatalog } from '#gw2/professions/ranger/profession.js';
import {
  handleSharedStanceHit,
  reactToSoulbeastBuff,
  reactToSoulbeastDamage
} from '#gw2/professions/ranger/specializations/soulbeast/mechanics/beastmode-effects.js';
import { createSoulbeastState } from '#gw2/professions/ranger/specializations/soulbeast/state.js';
import { REVENANT_LEGEND_IDS, REVENANT_TRAIT_IDS } from '#gw2/professions/revenant/data/ids.js';
import { THIEF_TRAIT_IDS } from '#gw2/professions/thief/data/ids.js';
import { specterModule } from '#gw2/professions/thief/specializations/specter/module.js';
import { WARRIOR_SKILL_IDS, WARRIOR_TRAIT_IDS } from '#gw2/professions/warrior/data/ids.js';
import { warriorProfession } from '#gw2/professions/warrior/profession.js';
import { StableEventQueue } from '#kernel/events/queue.js';
import { withProfile, withSkill } from '#tests/helpers/catalog-overrides.js';
import { wait } from '#tests/helpers/commands.js';
import { createTestConditionResolution } from '#tests/helpers/condition-resolution.js';
import { captureEffectEmissions } from '#tests/helpers/effect-emission.js';
import { createTestLiveEffects, grantTestEffect } from '#tests/helpers/live-effects.js';
import { observedRuntime, observeGw2Runtime } from '#tests/helpers/observed-runtime.js';
import { revenantHit, runRevenant } from '#tests/helpers/revenant-simulation.js';
import { runThief } from '#tests/helpers/thief-simulation.js';
import { bindTriggerPoints } from '#tests/helpers/trigger-points.js';

const READY_AT = 1;
const AFTER_READY_AT = 1.04;

// Live owners claim from each qualifying completion or landed strike; ICD deadlines stay exclusive at the boundary.
const revenantCooldown = (trait, duration) => (catalog) => withProfile(catalog, trait, { cooldown: duration });
const closeTo = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} !== ${expected}`);

test('Revenant Brutality claims at swap completion and honors the exclusive ICD boundary', () => {
  for (const duration of [2, 0]) {
    const run = (selectedTraitIds) =>
      runRevenant(
        [
          wait(1000),
          'Swap Weapons',
          ...(duration ? [wait(duration * 1000)] : []),
          'Swap Weapons',
          wait(1),
          'Swap Weapons'
        ],
        { selectedTraitIds, primaryWeapon: 'Sword', secondaryWeapon: 'Sword', weaponSet2Primary: 'Hammer' },
        {
          // Free weapon swaps isolate Brutality's own cooldown.
          catalog: (catalog) =>
            withSkill(
              revenantCooldown(REVENANT_TRAIT_IDS.BRUTALITY, duration)(catalog),
              SHARED_SKILL_IDS.SWAP_WEAPONS,
              { cooldown: 0 }
            )
        }
      );
    assert.equal(observedRuntime(run([])).procs.deadline('brutality'), 0);
    const result = run([REVENANT_TRAIT_IDS.BRUTALITY]);
    assert.deepEqual(result.warnings, []);
    // The swap at the exact deadline is blocked; the next action tick claims again from its own completion.
    assert.deepEqual(
      result.events
        .filter((event) => event.type === 'buff' && event.skillId === REVENANT_TRAIT_IDS.BRUTALITY)
        .map((event) => event.at),
      [1, 1 + duration + 0.04]
    );
    closeTo(observedRuntime(result).procs.deadline('brutality'), 1 + duration + 0.04 + duration);
  }
});

test('Revenant Vicious Reprisal claims only eligible strikes and honors the exclusive ICD boundary', () => {
  for (const duration of [2, 0]) {
    const run = (selectedTraitIds, boons = { resolution: true }) =>
      runRevenant(
        [wait(Math.round((2 + duration) * 1000))],
        { selectedTraitIds, boons },
        {
          catalog: revenantCooldown(REVENANT_TRAIT_IDS.VICIOUS_REPRISAL, duration),
          initialize(runtime) {
            // Summon-owned and zero-coefficient packets are ineligible even while Resolution is active.
            runtime.effects.emit({
              kind: 'packet',
              event: revenantHit(0.5, { actorType: 'summon', ownerActorType: 'player' })
            });
            runtime.effects.emit({ kind: 'packet', event: revenantHit(0.5, { coefficient: 0 }) });
            for (const at of [1, 1 + duration, 1 + duration + 0.04])
              runtime.effects.emit({ kind: 'packet', event: revenantHit(at) });
          }
        }
      );
    const might = (result) =>
      result.events.filter((event) => event.type === 'buff' && event.sourceId === REVENANT_TRAIT_IDS.VICIOUS_REPRISAL);
    assert.equal(observedRuntime(run([])).procs.deadline('viciousReprisal'), 0);
    assert.deepEqual(might(run([REVENANT_TRAIT_IDS.VICIOUS_REPRISAL], {})), []);
    const result = run([REVENANT_TRAIT_IDS.VICIOUS_REPRISAL]);
    assert.deepEqual(result.warnings, []);
    assert.deepEqual(
      might(result).map((event) => event.at),
      [1, 1 + duration + 0.04]
    );
    closeTo(observedRuntime(result).procs.deadline('viciousReprisal'), 1 + duration + 0.04 + duration);
  }
});

// Heal traits claim from the actual completion timestamp, with the shared strict cooldown boundary.
for (const [key, trait] of [
  ['darkDefense', NECROMANCER_TRAIT_IDS.DARK_DEFENSE],
  [ID.LESSER_SIGNET_OF_THE_LOCUST, NECROMANCER_TRAIT_IDS.MALICIOUS_SWARM]
]) {
  test(`Necromancer ${key} claims only after its live completion boundary`, () => {
    for (const selected of [false, true])
      for (const completion of [1, 1.04]) {
        const config = { specialization: 'Core', selectedTraitIds: selected ? [trait] : [] };
        const native = necromancerProfession.runtimeFor(config);
        const result = observeGw2Runtime({
          config,
          rotation: [{ type: 'wait', durationMs: completion * 1000 - 680 }, 'Well of Blood'],
          profession: {
            ...native,
            initialize(runtime) {
              native.initialize(runtime);

              if (trait === NECROMANCER_TRAIT_IDS.MALICIOUS_SWARM) runtime.cooldownController.setReadyAt(key, 1);
              else runtime.procs.setDeadline(key, 1);
            }
          }
        });
        const runtime = observedRuntime(result);
        const skillOwned = trait === NECROMANCER_TRAIT_IDS.MALICIOUS_SWARM;
        assert.equal(
          (skillOwned ? runtime.cooldownController.readyAt(key) : runtime.procs.deadline(key)) > 1,
          selected && (skillOwned || completion > 1)
        );
        assert.deepEqual(result.warnings, []);
      }
  });
}

// Keep map claims behind local eligibility, with Dhuumfire's explicit zero-interval bypass intact.
for (const [key, trait, invoke, literalDuration] of [
  ['siphonedPower', NECROMANCER_TRAIT_IDS.SIPHONED_POWER, strikeOpportunity],
  ['chillingDarkness', NECROMANCER_TRAIT_IDS.CHILLING_DARKNESS, conditionOpportunity],
  ['dhuumfire', NECROMANCER_TRAIT_IDS.DHUUMFIRE, strikeOpportunity]
]) {
  test(`Necromancer ${key} preserves scoped claims and exact boundaries`, () => {
    for (const duration of literalDuration == null ? [2, 0] : [literalDuration]) {
      const profiles = new Map(necromancerCatalog.balanceProfilesById);
      profiles.set(trait, { ...profiles.get(trait), cooldown: duration });
      const bypass = key === 'dhuumfire' && duration === 0;
      const elapsed = duration;
      // Each build owns its context and claim registry, because selection never changes once a context is in use.
      const scenario = (traits) => {
        const core = necromancerProfession.resolveProfession({}).createState({}).core;
        const { context } = professionContext({
          id: 'necromancer',
          catalog: necromancerCatalog,
          core,
          config: { target: { health: 100, startingHealthFraction: 0.4 } },
          traits
        });
        context.helpers = { skillsById: necromancerCatalog.skillsById };
        context.helpers = { ...necromancerCatalog, balanceProfilesById: profiles };
        const observed = { effects: 0 };
        context.effects = captureEffectEmissions({
          submit(event) {
            assert.equal(context.procs.deadline(key), gw2Time(bypass ? 0 : event.at + elapsed));
            observed.effects += 1;
            return event;
          }
        }).effects;
        const opportunity = (at) => {
          context.effectiveEnd = at;
          invoke(context, {
            type: key === 'chillingDarkness' ? 'condition' : 'damage',
            ...(key === 'chillingDarkness' ? { condition: 'Blindness' } : {}),
            at,
            actorType: 'summon',
            coefficient: 1,
            metadata: { necromancerShroudSkillOne: true, dhuumfireInterval: duration }
          });
        };

        return { context, observed, opportunity };
      };

      const unselected = scenario([]);
      unselected.opportunity(1);
      assert.equal(unselected.context.procs.deadline(key), 0);
      const { observed, opportunity } = scenario([trait]);
      opportunity(1);
      assert.ok(observed.effects > 0);
      const count = observed.effects;
      opportunity(1 + elapsed);
      assert.equal(observed.effects, bypass ? count * 2 : count);
      opportunity(1 + elapsed + 0.04);
      assert.ok(observed.effects > count);
      assert.equal('traitProcReadyAt' in necromancerProfession.resolveProfession({}).createState({}).core, false);
    }
  });
}

/** Captures shared-service submissions with explicit mechanic state while isolating one owned proc gate. */
function professionContext({ id, catalog, core, specialization = {}, kind = 'Core', config = {}, traits = [] }) {
  const events = [];
  const procs = [];
  const conditions = [];
  const context = {
    engagement: createCombatEngagement().query,
    procs: createProcRegistry(() => context),
    profession: { core, specialization: { kind, state: specialization } },

    // Resolver emitters use the canonical helper catalog for packet artwork as well as combat metadata.
    helpers: catalog,
    config: { profession: id, ...config },
    traits: new Set(traits.length ? traits : config.selectedTraitIds || []),
    activeWeaponSet: 1,
    queue: new StableEventQueue(),
    liveEffects: createTestLiveEffects(),

    events,
    query: { statsAt: () => ({}), timeline: createGw2TimelineIndex() },
    effects: captureEffectEmissions({
      now: () => context.time ?? 0,
      submit(event, delivery) {
        events.push(event);

        if (delivery.settlement === 'reaction') conditions.push(event);
        else context.queue.enqueue(event);

        return event;
      },
      announce(request) {
        procs.push(request);
        return { type: 'proc', ...request.attribution, ...request.announcement };
      }
    }).effects
  };
  // Bind real owner operations for this focused mechanic fixture.
  context.combat = createMechanicCombatServices(context, createTestConditionResolution(), {
    liveEffects: context.liveEffects,
    combo: createGw2ComboController()
  });
  return { context, events, procs, conditions };
}

test('Elementalist control traits stay blocked at the exact ICD boundary', () => {
  const state = catalystState.create();
  const { context, procs } = professionContext({
    id: 'elementalist',
    catalog: elementalistCatalog,
    core: createElementalistCoreState(),
    specialization: state,
    kind: 'Catalyst',
    traits: [ELEMENTALIST_TRAIT_IDS.VICIOUS_EMPOWERMENT]
  });
  context.procs.setDeadline('elementalist.catalyst.viciousEmpowerment', READY_AT);
  const event = { type: 'control', actorType: 'player', at: READY_AT, skillName: 'Boundary Control' };

  // Exercise the selected compiled producer rather than an obsolete private hook.
  const reaction = compileProfessionRules({
    traitTriggers: viciousEmpowerment.triggers.map((rule) => ({ ...rule, trait: viciousEmpowerment.id }))
  }).reactions['control.resolved'];
  reaction(context, event);
  assert.equal(context.procs.deadline('elementalist.catalyst.viciousEmpowerment'), READY_AT);
  assert.equal(procs.length, 0);

  reaction(context, { ...event, at: AFTER_READY_AT });
  assert.ok(context.procs.deadline('elementalist.catalyst.viciousEmpowerment') > AFTER_READY_AT);
  assert.equal(procs.length, 1);
});

test('Engineer condition traits stay blocked at the exact ICD boundary', () => {
  const core = createEngineerCoreState();
  const config = { selectedTraitIds: [ENGINEER_TRAIT_IDS.HEMATIC_FOCUS] };
  const { context } = professionContext({ id: 'engineer', catalog: engineerCatalog, core, config });
  context.procs.setDeadline('hematicFocus', READY_AT);
  const event = { type: 'condition', condition: 'Bleeding', actorType: 'player', at: READY_AT };

  const reaction = compileProfessionRules({
    traitTriggers: hematicFocus.triggers.map((rule) => ({ ...rule, trait: hematicFocus.id }))
  }).reactions['condition.applied'];
  reaction(context, event);
  assert.equal(context.procs.deadline('hematicFocus'), READY_AT);
  assert.equal(context.queue.pending().length, 0);

  reaction(context, { ...event, at: AFTER_READY_AT });
  assert.ok(context.procs.deadline('hematicFocus') > AFTER_READY_AT);
  assert.equal(context.queue.pending().length, 1);
});

test('Soulbeast stance ICDs share each stance boundary across recipients while cooldowns stay independent', () => {
  // Both stances accept the exact deadline for players and allies while rejecting earlier hits.
  for (const kind of ['one-wolf-pack', 'vulture-stance']) {
    for (const ally of [false, true]) {
      const state = createSoulbeastState();
      const field = kind === 'one-wolf-pack' ? 'ranger.soulbeast.oneWolfPack' : 'ranger.soulbeast.vultureStance';
      const { context } = professionContext({
        id: 'ranger',
        catalog: rangerCatalog,
        core: createRangerCoreState(),
        specialization: state,
        kind: 'Soulbeast'
      });
      context.procs.setDeadline(field, READY_AT);
      context.procs.setDeadline(`ranger.soulbeast.alliedStance:${kind}:1`, READY_AT);
      [{ at: 0, expiresAt: 10, stacks: 1, resolvedAudience: { includesSelf: true } }].forEach((application) =>
        grantTestEffect(context.liveEffects, { ...application, kind: kind })
      );
      const react = ally ? handleSharedStanceHit : reactToSoulbeastDamage;
      const event = {
        type: ally ? 'proc' : 'damage',
        actorType: 'player',
        source: 'ranger',
        coefficient: 1,
        skillName: 'Attack',
        kind,
        ...(ally ? { metadata: { triggeredByAlly: 1 } } : {})
      };
      for (const at of [0.96, READY_AT - 0.04]) react(context, { ...event, at });
      assert.equal(context.queue.pending().length, 0);
      const triggerAt = READY_AT;
      react(context, { ...event, at: triggerAt });
      assert.ok(context.queue.pending().length > 0);
      const deadline = ally
        ? context.procs.deadline(`ranger.soulbeast.alliedStance:${kind}:1`)
        : context.procs.deadline(field);
      assert.equal(deadline, triggerAt + (kind === 'one-wolf-pack' ? 1 : 0.28));

      if (ally) {
        const queued = context.queue.pending().length;
        react(context, { ...event, at: 1.04, metadata: { triggeredByAlly: 2 } });
        assert.ok(context.queue.pending().length > queued);
        assert.equal(context.procs.deadline(field), READY_AT);
      }
    }
  }
});

test('Ranger boon traits stay blocked at the exact ICD boundary', () => {
  const state = createSoulbeastState();
  const config = { selectedTraitIds: [RANGER_TRAIT_IDS.ESSENCE_OF_SPEED] };
  const { context } = professionContext({
    id: 'ranger',
    catalog: rangerCatalog,
    core: createRangerCoreState(),
    specialization: state,
    kind: 'Soulbeast',
    config
  });
  context.procs.setDeadline('ranger.soulbeast.essenceOfSpeed', READY_AT);
  const event = { type: 'buff', kind: 'quickness', at: READY_AT, resolvedAudience: { includesSelf: true } };

  reactToSoulbeastBuff(context, event);
  assert.equal(context.procs.deadline('ranger.soulbeast.essenceOfSpeed'), READY_AT);
  assert.equal(context.queue.pending().length, 0);

  reactToSoulbeastBuff(context, { ...event, at: AFTER_READY_AT });
  assert.ok(context.procs.deadline('ranger.soulbeast.essenceOfSpeed') > AFTER_READY_AT);
  assert.equal(context.queue.pending().length, 1);
});

test('Revenant boon traits stay blocked at the exact ICD boundary', () => {
  const result = runRevenant(
    [wait(2000)],
    {
      specialization: 'Renegade',
      selectedLegends: [REVENANT_LEGEND_IDS.RENEGADE, REVENANT_LEGEND_IDS.ASSASSIN],
      startingLegend: REVENANT_LEGEND_IDS.RENEGADE,
      selectedTraitIds: [REVENANT_TRAIT_IDS.BLOOD_FURY]
    },
    {
      initialize(runtime) {
        runtime.procs.setDeadline('revenant.renegade.bloodFury', READY_AT);
        for (const at of [READY_AT, AFTER_READY_AT])
          runtime.effects.emit({
            kind: 'packet',
            event: {
              type: 'buff',
              kind: 'fury',
              at,
              duration: 1,
              stacks: 1,
              source: 'fixture',
              sourceId: 'fixture',
              actorType: 'player'
            }
          });
      }
    }
  );
  assert.deepEqual(
    result.events
      .filter((event) => event.type === 'buff' && event.sourceId === REVENANT_TRAIT_IDS.BLOOD_FURY)
      .map((event) => event.at),
    [AFTER_READY_AT]
  );
  assert.ok(observedRuntime(result).procs.deadline('revenant.renegade.bloodFury') > AFTER_READY_AT);
});

// Exercise the compiled trigger at real resolver times, including the exclusive cooldown boundary.
test('Thief boon traits stay blocked at the exact ICD boundary', () => {
  const result = runThief(
    [wait(1100)],
    { selectedTraitIds: [THIEF_TRAIT_IDS.ASSASSINS_FURY] },
    {
      initialize(runtime) {
        runtime.procs.setDeadline(THIEF_TRAIT_IDS.ASSASSINS_FURY, READY_AT);
        for (const at of [READY_AT, AFTER_READY_AT])
          runtime.effects.emit({
            kind: 'packet',
            event: {
              type: 'buff',
              kind: 'fury',
              at,
              duration: 1,
              stacks: 1,
              source: 'fixture',
              sourceId: 'fixture',
              actorType: 'player'
            }
          });
      }
    }
  );
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(
    result.events.filter((event) => event.sourceId === THIEF_TRAIT_IDS.ASSASSINS_FURY).map((event) => event.at),
    [AFTER_READY_AT]
  );
  assert.ok(observedRuntime(result).procs.deadline(THIEF_TRAIT_IDS.ASSASSINS_FURY) > AFTER_READY_AT);
});

// Burst impacts use native invoked-skill recharge, which admits the exact ready action tick.
test('Magebane Tether admits a burst at its native recharge boundary', () => {
  for (const at of [READY_AT, AFTER_READY_AT]) {
    const config = { specialization: 'Spellbreaker', selectedTraitIds: [WARRIOR_TRAIT_IDS.MAGEBANE_TETHER] };
    const native = warriorProfession.runtimeFor(config);
    const result = observeGw2Runtime({
      config,
      rotation: [{ type: 'wait', durationMs: at * 1000 }],
      profession: {
        ...native,
        initialize(runtime) {
          native.initialize(runtime);
          runtime.cooldownController.setReadyAt(WARRIOR_SKILL_IDS.MAGEBANE_TETHER, READY_AT);
          runtime.effects.emit({
            kind: 'packet',
            event: {
              type: 'damage',
              at,
              actorType: 'player',
              source: 'warrior',
              sourceId: WARRIOR_SKILL_IDS.BREACHING_STRIKE,
              skillId: WARRIOR_SKILL_IDS.BREACHING_STRIKE,
              coefficient: 1,
              weaponStrengthProfileId: 'weapon.dagger'
            }
          });
        }
      }
    });
    assert.deepEqual(result.warnings, []);
    assert.equal(result.procSteps.filter((proc) => proc.skill === 'Magebane Tether').length, 1);
    assert.equal(
      observedRuntime(result).cooldownController.readyAt(WARRIOR_SKILL_IDS.MAGEBANE_TETHER) > READY_AT,
      true
    );
  }
});

test('Guardian charge procs stay blocked at the exact ICD boundary', () => {
  const state = firebrandState.create({ config: {}, catalog: guardianCatalog });
  state.ashes.readyAt = READY_AT;
  const { context, procs, conditions } = professionContext({
    id: 'guardian',
    catalog: guardianCatalog,
    core: createGuardianCoreState(),
    specialization: state,
    kind: 'Firebrand'
  });
  grantAshes(
    { ...context, time: 0, scheduleExpiry() {} },
    {
      source: 'epilogue',
      cause: { type: 'buff', at: 0 },
      charges: 2,
      lifetimeSeconds: 10,
      recipients: { includesSelf: true, maximumAllies: 0 }
    }
  );
  const event = { type: 'damage', actorType: 'player', coefficient: 1, at: READY_AT };

  reactToAshesHit(context, event);
  assert.equal(state.ashes.grants[0].count, 2);
  assert.equal(conditions.length, 0);

  reactToAshesHit(context, { ...event, at: AFTER_READY_AT });
  assert.equal(state.ashes.grants[0].count, 1);
  assert.equal(conditions.length, 1);
  assert.equal(conditions[0].skillName, 'Epilogue: Ashes of the Just');
  assert.equal(procs.length, 1);
});

test('Necromancer condition traits stay blocked at the exact ICD boundary', () => {
  const config = {
    specialization: 'Scourge',
    initialResource: 0,
    selectedTraitIds: [NECROMANCER_TRAIT_IDS.NOURISHING_ASHES]
  };
  const native = necromancerProfession.runtimeFor(config);
  for (const at of [READY_AT, AFTER_READY_AT]) {
    const result = observeGw2Runtime({
      config,
      rotation: [{ type: 'combat-start' }, { type: 'wait', durationMs: at * 1000 }],
      profession: {
        ...native,
        initialize(runtime) {
          native.initialize(runtime);
          runtime.procs.setDeadline('necromancer.scourge.nourishingAshes', READY_AT);
          runtime.effects.emit({
            kind: 'packet',
            event: {
              type: 'condition',
              condition: 'Burning',
              stacks: 1,
              duration: 1,
              at,
              source: 'test',
              sourceId: 'burning',
              actorType: 'player'
            }
          });
        }
      }
    });
    assert.equal(
      observedRuntime(result).procs.deadline('necromancer.scourge.nourishingAshes') > READY_AT,
      at === AFTER_READY_AT
    );
    assert.deepEqual(result.warnings, []);
  }
});

// Defiant interrupts claim before nested condition reactions; ordinary interrupts never consume an ICD.
test('Ineptitude claims only surviving effects on defiant targets at the event timestamp', () => {
  const trait = MESMER_TRAIT_IDS.INEPTITUDE;
  const key = 'mesmer.core.ineptitude';
  for (const defiant of [false, true]) {
    for (const duration of [0, 2]) {
      const catalog = withProfile(mesmerCatalog, trait, { internalCooldown: duration });
      const { context, conditions } = professionContext({
        id: 'mesmer',
        catalog,
        core: {},
        traits: [trait],
        config: { target: { defiant, activatingSkills: true } }
      });
      context.time = 99;
      const event = { type: 'control', actorType: 'player', at: 1, skillName: 'Interrupt' };
      context.helpers = withProfile(catalog, trait, {
        effects: [],
        removedEffectKeys: [JSON.stringify(['condition', 'Confusion'])]
      });
      mesmerControlOpportunity(context, event);
      assert.equal(context.procs.deadline(key), 0);
      assert.equal(conditions.length, 0);
      context.helpers = catalog;
      context.effects = captureEffectEmissions({
        submit(condition) {
          conditions.push(condition);
          assert.equal(context.procs.deadline(key), defiant ? condition.at + duration : 0);

          if (defiant && conditions.length === 1) mesmerControlOpportunity(context, event);

          return condition;
        }
      }).effects;

      mesmerControlOpportunity(context, event);
      assert.equal(conditions.length, 1);
      mesmerControlOpportunity(context, { ...event, at: 1 + duration });
      assert.equal(conditions.length, defiant ? 1 : 2);
      mesmerControlOpportunity(context, { ...event, at: 1 + duration + 0.04 });
      assert.equal(conditions.length, defiant ? 2 : 3);
    }
  }
});

// Non-ICD profile fields keep their own duration, and removed effects must leave the proc ready.
test('Demonic Lore claims its cooldown field only for a surviving Burning packet', () => {
  const id = NECROMANCER_TRAIT_IDS.DEMONIC_LORE;
  const catalog = withProfile(necromancerCatalog, id, { cooldown: 2, internalCooldown: 99 });
  const { context, conditions } = professionContext({
    id: 'necromancer',
    catalog,
    core: necromancerProfession.resolveProfession({}).createState({}).core,
    traits: [NECROMANCER_TRAIT_IDS.DEMONIC_LORE]
  });
  const key = 'necromancer.scourge.demonicLore';
  const event = { type: 'condition', condition: 'Torment', at: 1, actorType: 'player' };
  context.helpers = withProfile(catalog, id, {
    effects: [],
    removedEffectKeys: [JSON.stringify(['condition', 'Burning'])]
  });
  scourgeConditionOpportunity(context, event);
  assert.equal(context.procs.deadline(key), 0);
  context.helpers = catalog;
  context.effects = captureEffectEmissions({
    submit(condition) {
      assert.equal(context.procs.deadline(key), condition.at + 2);
      conditions.push(condition);

      if (conditions.length === 1) scourgeConditionOpportunity(context, event);

      return condition;
    }
  }).effects;

  scourgeConditionOpportunity(context, event);
  assert.equal(conditions.length, 1);
  scourgeConditionOpportunity(context, { ...event, at: 3 });
  assert.equal(conditions.length, 1);
  scourgeConditionOpportunity(context, { ...event, at: 3.04 });
  assert.equal(conditions.length, 2);
});

// Summons and allies have independent live claims; spirit hits share the player's interval.
test('Vampiric Presence preserves player and companion cooldown scopes', () => {
  const core = necromancerProfession.resolveProfession({}).createState({}).core;
  core.activeMinions.fixture = 2;
  const catalog = withProfile(necromancerCatalog, NECROMANCER_TRAIT_IDS.VAMPIRIC_PRESENCE, { cooldown: 2 });
  const { context } = professionContext({
    id: 'necromancer',
    catalog,
    core,
    traits: [NECROMANCER_TRAIT_IDS.VAMPIRIC_PRESENCE],
    config: { allies: { count: 0 } }
  });
  // Hit after the first Vampiric Aura pulse so only cooldown scoping decides the claims.
  const event = { type: 'damage', actorType: 'player', coefficient: 1, at: 5 };
  strikeOpportunity(context, event);
  strikeOpportunity(context, { ...event, actorType: 'summon', summonKind: 'spirit' });
  assert.equal(context.queue.pending().length, 1);
  for (const index of [0, 1, 0]) {
    strikeOpportunity(context, { ...event, actorType: 'summon', summonOwner: `minion:fixture:${index}` });
  }

  assert.equal(context.queue.pending().length, 3);
  for (const key of [
    'necromancer.core.vampiricPresence',
    'vampiricPresence:minion:fixture:0',
    'vampiricPresence:minion:fixture:1'
  ])
    assert.equal(context.procs.deadline(key), 7);
});

// In-game logs: no siphon before the first Vampiric Aura pulse, and the ICD bracket (498, 500] ms admits a
// hit exactly on the deadline.
test('Vampiric Presence waits for its first aura pulse and accepts a hit on its cooldown deadline', () => {
  const { context } = professionContext({
    id: 'necromancer',
    catalog: necromancerCatalog,
    core: necromancerProfession.resolveProfession({}).createState({}).core,
    traits: [NECROMANCER_TRAIT_IDS.VAMPIRIC_PRESENCE],
    config: { allies: { count: 0 } }
  });
  const profile = necromancerCatalog.balanceProfilesById.get(NECROMANCER_TRAIT_IDS.VAMPIRIC_PRESENCE);
  const cooldown = balanceProfileNumber(profile, 'cooldown');
  const firstPulse = balanceProfileNumber(profile, 'auraPulseInterval') / 2;
  const event = { type: 'damage', actorType: 'player', coefficient: 1, at: firstPulse - 0.04 };
  strikeOpportunity(context, event);
  assert.equal(context.queue.pending().length, 0, 'no siphon before the first aura pulse');
  assert.equal(context.procs.deadline('necromancer.core.vampiricPresence'), 0, 'a gated hit spends no cooldown');
  strikeOpportunity(context, { ...event, at: firstPulse });
  strikeOpportunity(context, { ...event, at: firstPulse + cooldown - 0.04 });
  assert.equal(context.queue.pending().length, 1, 'a hit before the deadline stays on cooldown');
  strikeOpportunity(context, { ...event, at: firstPulse + cooldown });
  assert.equal(context.queue.pending().length, 2, 'a hit on the deadline procs');
});

// In-game chat shows the in-shroud siphon at about twice the base (221 vs 112) for every aura recipient.
test('Vampiric Presence uses the shroud packet for player and minion hits while in shroud', () => {
  const core = necromancerProfession.resolveProfession({}).createState({}).core;
  core.activeMinions.fixture = 1;
  core.activeShroud = 'death';
  const { context } = professionContext({
    id: 'necromancer',
    catalog: necromancerCatalog,
    core,
    traits: [NECROMANCER_TRAIT_IDS.VAMPIRIC_PRESENCE],
    config: { allies: { count: 0 } }
  });
  const event = { type: 'damage', actorType: 'player', coefficient: 1, at: 5 };
  strikeOpportunity(context, event);
  strikeOpportunity(context, { ...event, actorType: 'summon', summonOwner: 'minion:fixture:0' });
  core.activeShroud = 'lich';
  strikeOpportunity(context, { ...event, at: 6 });
  assert.deepEqual(
    context.events.map((siphon) => siphon.flatStrikeBase),
    [129, 129, 65],
    'Lich Form is a transform, not shroud'
  );
});

// An explicit combat start anchors the aura pulse; pending setup never has the aura.
test('Vampiric Aura pulses relative to an explicit combat start', () => {
  const { context } = professionContext({
    id: 'necromancer',
    catalog: necromancerCatalog,
    core: necromancerProfession.resolveProfession({}).createState({}).core,
    traits: [NECROMANCER_TRAIT_IDS.VAMPIRIC_PRESENCE],
    config: { allies: { count: 0 } }
  });
  const profile = necromancerCatalog.balanceProfilesById.get(NECROMANCER_TRAIT_IDS.VAMPIRIC_PRESENCE);
  const firstPulse = 10 + balanceProfileNumber(profile, 'auraPulseInterval') / 2;
  const event = { type: 'damage', actorType: 'player', coefficient: 1, at: firstPulse };
  const engagement = createCombatEngagement({ authoredMarkers: 1 });
  context.engagement = engagement.query;
  strikeOpportunity(context, event);
  assert.equal(context.queue.pending().length, 0, 'pending setup has no aura');
  engagement.discoverBoundary(10);
  strikeOpportunity(context, { ...event, at: firstPulse - 0.04 });
  assert.equal(context.queue.pending().length, 0, 'the first pulse follows the explicit start');
  strikeOpportunity(context, event);
  assert.equal(context.queue.pending().length, 1);
});

// Repeated and invalid recipient IDs cannot consume another ally's independent interval.
test('Dark Sentry claims each eligible ally once and retains strict recipient deadlines', () => {
  const runtime = observedRuntime(
    runThief([], { specialization: 'Specter', allies: { count: 2, strikesPerSecond: 0 } })
  );
  const invoke = specterModule.hooks.tasks['thief.specter-dark-sentry'];
  runtime.time = 1;
  runtime.procs.setDeadline('thief.specter.darkSentry:1', 1);
  const barrier = {
    type: 'buff',
    kind: 'barrier',
    at: 1,
    source: 'Fixture',
    sourceId: 'fixture.barrier',
    actorType: 'player',
    stacks: 1,
    duration: 5
  };
  invoke(runtime.mechanics, { allyIndices: [0, 1, 2, 2, 3, 1.5], cause: barrier });
  assert.equal(runtime.procs.deadline('thief.specter.darkSentry:1'), 1);
  const secondDeadline = runtime.procs.deadline('thief.specter.darkSentry:2');
  assert.ok(secondDeadline > 1);
  for (const index of [0, 3, 1.5]) assert.equal(runtime.procs.deadline(`thief.specter.darkSentry:${index}`), 0);
  runtime.time = 1.04;
  invoke(runtime.mechanics, { allyIndices: [1, 2], cause: { ...barrier, at: runtime.time } });
  assert.ok(runtime.procs.deadline('thief.specter.darkSentry:1') > 1.04);
  assert.equal(runtime.procs.deadline('thief.specter.darkSentry:2'), secondDeadline);
});

/** Fixtures fire the compiled selected listeners, including their shared ordering and admission gates. */
function strikeOpportunity(runtime, event) {
  bindTriggerPoints(runtime, necromancerProfession, runtime.config);
  runtime.fireTrigger(necromancerStrike, {
    event: { coefficient: 1, ...event },
    details: {},
    firstHit: Number(event.hitIndex || 1) === 1,
    shroudSkillOne: event.metadata?.necromancerShroudSkillOne === true
  });
}

function conditionOpportunity(runtime, event) {
  bindTriggerPoints(runtime, necromancerProfession, runtime.config);
  runtime.fireTrigger(necromancerConditionApplied, { event });
}

function scourgeConditionOpportunity(runtime, event) {
  bindTriggerPoints(runtime, necromancerProfession, { ...runtime.config, specialization: 'Scourge' });
  runtime.fireTrigger(scourgeConditionApplied, { event });
}

/** The control point retains Chaos-before-Dueling ordering and compiler-owned selection in this fixture. */
function mesmerControlOpportunity(runtime, event) {
  bindTriggerPoints(runtime, mesmerProfession);
  runtime.fireTrigger(mesmerControlAccepted, { event });
}
