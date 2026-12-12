import assert from 'node:assert/strict';
import test from 'node:test';

import { applyBalanceProfilePatch, applySkillPatch } from '#gw2/integrations/patches/authoring/patches.js';
import { createAlliedStrikeController } from '#gw2/platform/combat/state/allied-strikes.js';
import { createGw2ComboController } from '#gw2/platform/combos/resolution.js';
import { applySkillSideEffects } from '#gw2/platform/effects/action-dispatch.js';
import { createMechanicCombatServices } from '#gw2/platform/resolver/mechanic-services.js';
import {
  applyShatteringStoneBuff,
  triggerShatteringStone
} from '#gw2/professions/elementalist/core/mechanics/pistol.js';
import { elementalistProfession } from '#gw2/professions/elementalist/profession.js';
import { ENGINEER_TRAIT_IDS as ENGINEER } from '#gw2/professions/engineer/data/ids.js';
import { engineerProfession } from '#gw2/professions/engineer/profession.js';
import { solarFocusingLens } from '#gw2/professions/engineer/specializations/holosmith/traits/index.js';
import { necromancerEffectStates } from '#gw2/professions/necromancer/core/effect-state.js';
import { overflowingThirst } from '#gw2/professions/necromancer/core/traits/blood-magic/index.js';
import { NECROMANCER_TRAIT_IDS as NECROMANCER } from '#gw2/professions/necromancer/data/ids.js';
import { necromancerProfession } from '#gw2/professions/necromancer/profession.js';
import { rangerCoreHooks } from '#gw2/professions/ranger/core/hooks.js';
import { rangerPetCompanionId } from '#gw2/professions/ranger/core/mechanics/pet-attributes.js';
import { reactToRangerCoreDamage } from '#gw2/professions/ranger/core/mechanics/reactions.js';
import {
  handleRangerSharpeningStone,
  triggerSharpeningStone
} from '#gw2/professions/ranger/core/skills/slot-skills.js';
import {
  handleRangerPoisonousStrikes,
  triggerPoisonousStrikes
} from '#gw2/professions/ranger/core/skills/weapons/dagger.js';
import { handleRangerBloodThirst } from '#gw2/professions/ranger/core/skills/weapons/shortbow.js';
import { RANGER_SKILL_IDS as RANGER } from '#gw2/professions/ranger/data/ids.js';
import { rangerProfession } from '#gw2/professions/ranger/profession.js';
import { reactToSoulbeastDamage } from '#gw2/professions/ranger/specializations/soulbeast/mechanics/beastmode-effects.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';
import { THIEF_SKILL_IDS as THIEF } from '#gw2/professions/thief/data/ids.js';
import { thiefProfession } from '#gw2/professions/thief/profession.js';
import { antiquaryResolverEventReactions } from '#gw2/professions/thief/specializations/antiquary/mechanics/artifact-effects.js';
import { activeBatches } from '#kernel/resources/batch-list.js';
import { withSkill } from '#tests/helpers/catalog-overrides.js';
import { createTestConditionResolution } from '#tests/helpers/condition-resolution.js';
import { captureEffectEmissions } from '#tests/helpers/effect-emission.js';
import { resolvedTestHitDetails } from '#tests/helpers/gw2-resolver.js';
import { createTestLiveEffects } from '#tests/helpers/live-effects.js';
import { projectObservedState } from '#tests/helpers/observed-runtime.js';
import { snapshotProfessionState } from '#tests/helpers/profession-state.js';
import { runThief } from '#tests/helpers/thief-simulation.js';
import { bindTriggerPoints } from '#tests/helpers/trigger-points.js';

// Real state owners and catalogs isolate grant contracts without relying on saved rotation packets.
function contextFor(profession, specialization, selectedTraitIds = []) {
  const config = { specialization, selectedTraitIds, allies: { count: 1, strikesPerSecond: 0 } };
  const runtime = profession.resolveProfession(config);
  const state = runtime.createState(config);
  // Capture the real shared materialization boundary while keeping grant state transitions isolated.
  const { effects, events } = captureEffectEmissions();

  const context = {
    traits: new Set(selectedTraitIds),
    config,
    profession: state,

    helpers: runtime.catalog,
    state: { time: 0, profession: state, cooldowns: new Map() },
    events,
    effects,
    liveEffects: createTestLiveEffects(),

    cooldownController: { readyAt: () => undefined, reduceSkillRecharge() {} },
    start: 0,
    effectiveEnd: 1
  };
  context.combat = createMechanicCombatServices(context, createTestConditionResolution(), {
    liveEffects: context.liveEffects,
    combo: createGw2ComboController()
  });
  // Manual grant tests use the real recipient capability with no autonomous strike rate.
  context.alliedStrikes = createAlliedStrikeController(() => context, {
    schedule() {},
    captureCause: () => null,
    withCause: (_cause, run) => run()
  }).grants;
  return context;
}

test('Taste for Blood spends insertion-ordered batches independently with application-time and expiry guards', () => {
  const context = contextFor(necromancerProfession, 'Core', [NECROMANCER.OVERFLOWING_THIRST]);
  const audience = { includesSelf: true, alliedPlayerCount: 1, companionIds: ['minion:test'] };
  grantTasteForBlood(context, { at: 1, stacks: 2, duration: 10, resolvedAudience: audience });
  grantTasteForBlood(context, { at: 2, stacks: 1, duration: 3, resolvedAudience: audience });
  const pools = context.profession.core.tasteForBloodGrants;
  const original = pools.self[0];
  const hit = (at, actorType = 'player', summonOwner) =>
    spendTasteForBlood(context, { at, actorType, summonOwner, skillName: 'Test strike' });
  hit(0);
  assert.deepEqual(
    pools.self.map((grant) => grant.count),
    [2, 1]
  );
  hit(2);
  // Shared consumption preserves the captured batch and updates its authoritative charge count.
  assert.equal(original.count, 1);
  assert.equal(pools.self[0], original);
  assert.deepEqual(
    pools.self.map((grant) => [grant.count, grant.expiresAt]),
    [
      [1, 11],
      [1, 5]
    ]
  );
  assert.equal(pools['ally:1'], undefined, 'zero strike rate creates no unusable allied batches');
  assert.deepEqual(
    pools['companion:minion:test'].map((grant) => grant.count),
    [2, 1]
  );
  hit(2, 'summon', 'minion:test');
  assert.deepEqual(
    pools['companion:minion:test'].map((grant) => grant.count),
    [1, 1]
  );
  // A detached report reflects the canonical remaining counts without consuming them.
  const before = structuredClone(pools);
  const effects = necromancerEffectStates(context);
  assert.deepEqual(effects.find((effect) => effect.recipient === 'self').windows, [
    { stacks: 1, expiresAt: 11 },
    { stacks: 1, expiresAt: 5 }
  ]);
  assert.deepEqual(pools, before);
  hit(3);
  assert.equal(original.count, 0, 'every reference observes exhaustion after the batch leaves its pool');
  assert.deepEqual(
    pools.self.map((grant) => grant.expiresAt),
    [5]
  );
  const count = context.events.length;
  hit(5.04);
  assert.equal(context.events.length, count);
  const expired = pools.self[0];
  // Appending prunes the closed batch without refreshing other recipients' grants.
  grantTasteForBlood(context, { at: 5.04, stacks: 1, duration: 2, resolvedAudience: { includesSelf: true } });
  assert.equal(pools.self.includes(expired), false);
  assert.equal(expired.expiresAt, 5, 'pruning leaves the captured expiry unchanged');
  assert.deepEqual(
    pools.self.map((grant) => grant.expiresAt),
    [7.04]
  );
  assert.equal(pools['ally:1'], undefined);
  hit(5.04);
  assert.deepEqual(pools.self, []);
});

test('Taste for Blood preserves charges when its authored strike is removed', () => {
  const context = contextFor(necromancerProfession, 'Core', [NECROMANCER.OVERFLOWING_THIRST]);
  context.helpers = applyBalanceProfilePatch(context.helpers, {
    balanceProfiles: { [NECROMANCER.OVERFLOWING_THIRST]: { removeEffects: [{ type: 'strike', name: 'Strike' }] } }
  });
  grantTasteForBlood(context, { at: 1, stacks: 2, duration: 5, resolvedAudience: { includesSelf: true } });
  spendTasteForBlood(context, { at: 2, actorType: 'player' });
  assert.equal(context.profession.core.tasteForBloodGrants.self[0].count, 2);
  assert.deepEqual(context.events, []);
});

test('Sharpening Stone batches spend earliest expiry without spending on expired, excluded, or removed hits', () => {
  const context = contextFor(rangerProfession, 'Core');
  const core = context.profession.core;
  handleRangerSharpeningStone(context, { at: 1, charges: 2.9, duration: 10 });
  handleRangerSharpeningStone(context, { at: 2, charges: 2, duration: 3 });
  assert.deepEqual(
    core.sharpeningStoneGrants.map((grant) => [grant.count, grant.expiresAt]),
    [
      [2, 5],
      [2, 11]
    ]
  );
  const hit = { at: 2, actorType: 'player', coefficient: 1 };
  triggerSharpeningStone(context, hit);
  assert.deepEqual(
    core.sharpeningStoneGrants.map((grant) => grant.count),
    [1, 2]
  );
  // Observe live entitlement at each hit boundary independently of retained expired storage.
  for (const fields of [{ actorType: 'effect' }, { actorType: 'summon' }, { coefficient: 0 }])
    triggerSharpeningStone(context, { ...hit, at: 5.000001, ...fields });
  assert.deepEqual(
    activeBatches(core.sharpeningStoneGrants, 5.000001, { order: 'earliest-expiry' }).map((grant) => [
      grant.count,
      grant.expiresAt
    ]),
    [[2, 11]]
  );
  assert.equal(context.events.length, 1);
  triggerSharpeningStone(context, { ...hit, at: 5.000001 });
  assert.equal(activeBatches(core.sharpeningStoneGrants, 5.000001, { order: 'earliest-expiry' })[0].count, 1);
  // Remove only the skill-owned follow-up while retaining the independently expiring charge batches.
  const catalog = context.helpers;
  context.helpers = applySkillPatch(context.helpers, {
    skills: {
      [RANGER.SHARPENING_STONE]: {
        sideEffects: { 'sharpening-stone': { removeEffects: [{ type: 'condition', name: 'Bleeding' }] } }
      }
    }
  });
  triggerSharpeningStone(context, { ...hit, at: 6 });
  assert.equal(activeBatches(core.sharpeningStoneGrants, 6, { order: 'earliest-expiry' })[0].count, 1);
  context.helpers = catalog;
  triggerSharpeningStone(context, { ...hit, at: 11.000001 });
  assert.deepEqual(activeBatches(core.sharpeningStoneGrants, 11.000001, { order: 'earliest-expiry' }), []);
  assert.equal(context.events.length, 2);
});

test('Shattering Stone replaces self grants and spends eligible player or effect hits', () => {
  const context = contextFor(elementalistProfession, 'Core');
  const core = context.profession.core;
  const grant = { kind: 'shattering stone', at: 1, stacks: 2, duration: 2, resolvedAudience: { includesSelf: true } };
  applyShatteringStoneBuff(context, { ...grant, resolvedAudience: { includesSelf: false } });
  assert.equal(core.shatteringStone.count, 0);
  applyShatteringStoneBuff(context, grant);
  for (const event of [
    { actorType: 'summon', coefficient: 1 },
    { actorType: 'player', coefficient: 0 }
  ]) {
    triggerShatteringStone(context, { at: 2, ...event });
  }

  assert.equal(core.shatteringStone.count, 2);
  triggerShatteringStone(context, { at: 2, actorType: 'effect', coefficient: 1 });
  assert.equal(core.shatteringStone.count, 1);
  assert.equal(context.events[0].condition, 'Bleeding');
  assert.equal(context.events[0].at, 2);
  applyShatteringStoneBuff(context, { ...grant, at: 2 });
  assert.equal(core.shatteringStone.count, 2);
  assert.equal(core.shatteringStone.expiresAt, 4);
  triggerShatteringStone(context, { at: 3, actorType: 'player', coefficient: 1 });
  triggerShatteringStone(context, { at: 4.000001, actorType: 'player', coefficient: 1 });
  assert.equal(core.shatteringStone.count, 1);
});

test('Poisonous Strikes gives pet and merged player separate inclusive-expiry grants', () => {
  const context = contextFor(rangerProfession, 'Soulbeast');
  const core = context.profession.core;
  const merged = context.profession.specialization.state;
  merged.beastmodeActive = false;
  const pet = {
    at: 2,
    source: 'ranger-pet',
    actorType: 'summon',
    summonOwner: rangerPetCompanionId(context),
    coefficient: 1,
    skillName: 'Pet strike'
  };
  const player = { at: 2, source: 'ranger', actorType: 'player', coefficient: 1, skillName: 'Player strike' };
  handleRangerPoisonousStrikes(context, { at: 1, charges: 3, duration: 2, summonOwner: pet.summonOwner });
  for (const event of [player, { ...pet, coefficient: 0 }, { ...pet, summonOwner: 'other' }])
    triggerPoisonousStrikes(context, event);
  assert.equal(core.pet.poisonousStrikes.count, 3);
  triggerPoisonousStrikes(context, pet);
  assert.equal(core.pet.poisonousStrikes.count, 2);
  merged.beastmodeActive = true;
  reactToSoulbeastDamage(context, player);
  assert.equal(core.pet.poisonousStrikes.count, 2);
  handleRangerPoisonousStrikes(context, { at: 2, charges: 2, duration: 1 });
  reactToSoulbeastDamage(context, player);
  assert.equal(core.player.poisonousStrikes.count, 1);
  assert.equal(context.events[0].independentConditionOwner, true);
  assert.equal(context.events[1].ownerActorType, 'player');
  // Pet and merged-player charge consumption both emit independent proc identities.
  assert.equal(context.events[0].procActivation.count, 1);
  assert.equal(context.events[1].procActivation.count, 1);
  assert.notEqual(context.events[0].procActivation.id, context.events[1].procActivation.id);
  triggerPoisonousStrikes(context, { ...pet, at: 3 });
  reactToSoulbeastDamage(context, { ...player, at: 3 });
  assert.equal(core.player.poisonousStrikes.count, 0);
  handleRangerPoisonousStrikes(context, { at: 3, charges: 2, duration: 1, summonOwner: pet.summonOwner });
  triggerPoisonousStrikes(context, { ...pet, at: 4.001 });
  assert.equal(core.pet.poisonousStrikes.count, 0);
});

test('Blood Thirst grants merged players twelve seconds, replaces remaining charges, and respects strike eligibility', () => {
  // The intentional player duration applies in Beastmode, where player strikes consume the pet's charges.
  const context = contextFor(rangerProfession, 'Soulbeast');
  // Grant and hit boundaries dispatch through the selected profession listeners.
  bindTriggerPoints(context, rangerProfession, context.config);
  context.profession.specialization.state.beastmodeActive = true;
  const core = context.profession.core;
  const skill = context.helpers.skillsById.get(RANGER.CRIPPLING_SHOT);
  const grant = (at) => {
    context.time = at;
    // Dispatch the skill's declared commitment reward through the same path as the runtime.
    applySkillSideEffects(
      context,
      { skill, start: at, fullEnd: at, effectiveEnd: at },
      'castCommit',
      rangerCoreHooks.sideEffectHandlers
    );
    const event = context.events.at(-1);
    assert.equal(event.duration, 12);
    handleRangerBloodThirst(context, event);
  };

  grant(1);
  assert.equal(core.bloodThirst.count, 3);
  assert.equal(core.bloodThirst.expiresAt, 13);
  const hit = { at: 2, source: 'ranger', actorType: 'player', coefficient: 1 };
  for (const fields of [
    { sourceId: skill.id },
    { source: 'ranger-pet', actorType: 'summon' },
    { actorType: 'effect' },
    { coefficient: 0 },
    { coefficient: undefined }
  ]) {
    reactToRangerCoreDamage(context, { ...hit, ...fields });
  }

  assert.equal(core.bloodThirst.count, 3);
  reactToRangerCoreDamage(context, hit);
  assert.equal(core.bloodThirst.count, 2);
  assert.equal(context.events.at(-1).condition, 'Bleeding');
  grant(2);
  assert.equal(core.bloodThirst.count, 3);
  assert.equal(core.bloodThirst.expiresAt, 14);
  reactToRangerCoreDamage(context, { ...hit, at: 13.999 });
  assert.equal(core.bloodThirst.count, 2);
  const count = context.events.length;
  reactToRangerCoreDamage(context, { ...hit, at: 14.000001 });
  reactToRangerCoreDamage(context, { ...hit, at: 15 });
  assert.equal(core.bloodThirst.count, 0);
  assert.equal(context.events.length, count);
});

test('Solar Focusing Lens keeps not-before eligibility and live spending', () => {
  const context = contextFor(engineerProfession, 'Holosmith', [ENGINEER.SOLAR_FOCUSING_LENS]);
  const state = context.profession.specialization.state;
  const grant = solarFocusingLens.lifetime.eventHandlers['engineer.solar-focusing-lens'];
  grant(context, { at: 1.001, stacks: 2, duration: 1 });
  assert.equal(state.solarFocusingLens.expiresAt, 2.04);
  const hit = { at: 1, actorType: 'player', coefficient: 1 };
  assert.equal(solarFocusingLens.lifetime.reactions['damage.resolving'](context, hit), undefined);
  assert.equal(
    solarFocusingLens.lifetime.reactions['damage.resolving'](context, { ...hit, at: 1.1, actorType: 'effect' }),
    undefined
  );
  assert.equal(state.solarFocusingLens.count, 2);
  assert.deepEqual(solarFocusingLens.lifetime.reactions['damage.resolving'](context, { ...hit, at: 1.001 }), {
    solarFocusingLens: true
  });
  assert.equal(state.solarFocusingLens.count, 1);
  assert.equal(state.solarFocusingLens.expiresAt, 2.04);
  grant(context, { at: 2.001, stacks: 2, duration: 1 });
  assert.equal(state.solarFocusingLens.count, 2);
  assert.deepEqual(solarFocusingLens.lifetime.reactions['damage.resolving'](context, { ...hit, at: 3.04 }), {
    solarFocusingLens: true
  });
  assert.equal(solarFocusingLens.lifetime.reactions['damage.resolving'](context, { ...hit, at: 3.040001 }), undefined);
  assert.equal(state.solarFocusingLens.count, 1);
});

test('Mistburn retains independent grants, spends newest first, and excludes its granting hit', () => {
  // Recasts retain old charges without extending their expiry or consuming them before newer charges.
  const observed = {};
  const hit = { type: 'damage', actorType: 'player', coefficient: 0 };
  const react = (runtime, event) =>
    antiquaryResolverEventReactions.damage(runtime, { ...hit, at: runtime.time, ...event });
  const charges = (runtime) =>
    activeBatches(runtime.profession.specialization.state.mistburn.grants, runtime.time, { order: 'insertion' }).reduce(
      (sum, grant) => sum + grant.count,
      0
    );
  const result = runThief(
    [
      'Skritt Swipe',
      'Mistburn Mortar',
      { type: 'wait', durationMs: 2200 },
      'Skritt Swipe',
      'Mistburn Mortar',
      { type: 'wait', durationMs: 10100 }
    ],
    { specialization: 'Antiquary' },
    {
      catalog: (live) => withSkill(live, THIEF.SKRITT_SWIPE, { cooldown: 0 }),
      probes: [
        [
          2,
          (runtime) => {
            observed.initial = charges(runtime);
            // The Mortar's own strikes, non-strike packets, and effect actors cannot spend a charge.
            for (const event of [
              { skillId: THIEF.MISTBURN_MORTAR },
              { coefficient: undefined },
              { actorType: 'effect' }
            ])
              react(runtime, event);
            observed.ineligible = charges(runtime);
            react(runtime, {});
            observed.spent = charges(runtime);
          }
        ],
        [3.9, (runtime) => (observed.regranted = charges(runtime))],
        [
          4.08,
          (runtime) => {
            react(runtime, {});
            observed.grants = runtime.profession.specialization.state.mistburn.grants.map((grant) => grant.count);
          }
        ],
        [11.2, (runtime) => (observed.afterOldExpiry = charges(runtime))],
        [
          13.84,
          (runtime) => {
            react(runtime, {});
            observed.atExpiry = charges(runtime);
            observed.projected = projectObservedState(thiefProfession, {
              profession: runtime.profession,
              time: runtime.time
            })[STATE.MISTBURN];
          }
        ]
      ]
    }
  );
  assert.deepEqual(result.warnings, []);
  assert.ok(observed.initial > 1);
  assert.equal(observed.ineligible, observed.initial);
  assert.equal(observed.spent, observed.initial - 1, 'zero coefficient is still an authored strike');
  // The spent charge applies its Burning at the strike's own instant.
  assert.ok(
    result.resolvedEvents.some(
      (event) => event.name === 'Mistburn Mortar - Charged Strike' && event.condition === 'Burning' && event.at === 2
    )
  );
  assert.equal(observed.regranted, observed.initial * 2 - 1);
  assert.deepEqual(observed.grants, [observed.initial - 1, observed.initial - 1]);
  assert.equal(observed.afterOldExpiry, observed.initial - 1);
  // After its deadline the grant has expired: a strike spends nothing and the projection is empty.
  assert.equal(observed.atExpiry, 0);
  assert.equal(observed.projected.count, 0);
});

test('Mistburn projects its grant without aliases or mutations to runtime state', () => {
  const context = contextFor(thiefProfession, 'Antiquary');
  const state = context.profession.specialization.state;
  state.mistburn = {
    grants: [
      { count: 3, expiresAt: 5 },
      { count: 2, expiresAt: 8 }
    ],
    readyAt: 0
  };
  context.state.time = 2;
  const projected = projectObservedState(thiefProfession, { ...context.state });
  assert.equal(projected[STATE.MISTBURN].count, 5);
  assert.equal(projected[STATE.MISTBURN].expiresAt, 5);
  for (const internal of [state, snapshotProfessionState(context.profession), projected]) {
    assert.equal(Object.hasOwn(internal, 'mistburnCharges'), false);
    assert.equal(Object.hasOwn(internal, 'mistburnExpiresAt'), false);
  }

  // Presentation consumes the detached planning observation.
  for (const professionState of [projected]) {
    const items = thiefProfession.ui.rotationStateSnapshot({
      balanceContext: { catalog: thiefProfession.catalog },
      specialization: 'Antiquary',
      professionState,
      atSeconds: 2
    });
    assert.equal(items.find((item) => item.id === 'antiquary-mistburn-mortar')?.value, '5 charges · 3.0s');
  }

  context.state.time = 5.000001;
  assert.equal(projectObservedState(thiefProfession, { ...context.state })[STATE.MISTBURN].count, 2);
  assert.equal(state.mistburn.grants[0].count, 3, 'projection must not expire the live runtime grant');
  for (const grant of state.mistburn.grants) grant.count = 0;
  context.state.time = 2;
  assert.equal(projectObservedState(thiefProfession, { ...context.state })[STATE.MISTBURN].count, 0);
  const core = contextFor(thiefProfession, 'Core');
  const inactive = projectObservedState(thiefProfession, { ...core.state });
  assert.equal(Object.hasOwn(inactive, STATE.MISTBURN), false);
});

/** Explicitly admitted charges use retained delivery hooks independently of new cast admission. */
function grantTasteForBlood(runtime, event) {
  overflowingThirst.lifetime.reactions['buff.applied'](runtime, { ...event, kind: 'taste-for-blood' });
}

function spendTasteForBlood(runtime, event) {
  overflowingThirst.lifetime.reactions['damage.resolved'](
    runtime,
    { coefficient: 1, ...event },
    resolvedTestHitDetails()
  );
}
