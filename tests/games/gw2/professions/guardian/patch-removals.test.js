import assert from 'node:assert/strict';
import test from 'node:test';

import { applyBalanceProfilePatch } from '#gw2/integrations/patches/authoring/patches.js';
import { withPatchPreview } from '#gw2/integrations/patches/authoring/profession.js';
import { skillEffectKey } from '#gw2/platform/effects/validation.js';
import { createCatalogNormalizer } from '#gw2/platform/skills/validation.js';
import { virtueBoons } from '#gw2/professions/guardian/app/tooltips/shared.js';
import { guardianCatalog } from '#gw2/professions/guardian/catalog.js';
import { GUARDIAN_SKILL_IDS as SKILL, GUARDIAN_TRAIT_IDS as TRAIT } from '#gw2/professions/guardian/data/ids.js';
import { guardianProfession } from '#gw2/professions/guardian/profession.js';
import { bindFirebrandUi } from '#gw2/professions/guardian/specializations/firebrand/presentation.js';
import { ashesBurningSkill } from '#gw2/professions/guardian/specializations/firebrand/skills/tome-skills.js';
import { willbenderBuffPolicies } from '#gw2/professions/guardian/specializations/willbender/effect-state.js';
import { willbenderVirtueTriggered } from '#gw2/professions/guardian/specializations/willbender/mechanics/trigger-points.js';
import { lethalTempoParameters } from '#gw2/professions/guardian/specializations/willbender/traits/behavior.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';
import { runGuardian } from '#tests/helpers/guardian-simulation.js';
import { createObservedProfessionSimulator, observedRuntime } from '#tests/helpers/observed-runtime.js';
import { captureTriggerPoint } from '#tests/helpers/trigger-points.js';

const firebrandUi = bindFirebrandUi(guardianCatalog);

// Small rotations isolate deletion, surviving edits, and owned state without benchmark-shaped assertions.
function run(balanceProfiles, specialization, rotation, selectedTraitIds = [], extra = {}, skills = {}) {
  const profession = withPatchPreview(guardianProfession, {
    id: 'guardian-removal',
    label: 'Guardian removal',
    professions: { guardian: { balanceProfiles, skills } }
  });
  const result = createObservedProfessionSimulator(profession, {
    specialization,
    selectedTraitIds,
    patchId: 'guardian-removal',
    ...extra
  })(undefined, rotation);
  assert.deepEqual(result.warnings, []);
  return result;
}

const remove = (type, name) => ({ removeEffects: [{ type, name }] });
const has = (result, type, field, value) =>
  result.events.some((event) => event.type === type && event[field] === value);

test('a virtue tooltip keeps the trigger attached to its surviving or replaced boon', () => {
  const describe = virtueBoons('Fixture');
  const { normalizeSkillEffects } = createCatalogNormalizer(guardianCatalog);
  const effect = (name, boon) => ({ type: 'boon', name, boon, duration: 3, stacks: 1 });
  // The unrelated boon and reversed survivors make positional labeling observable.
  const survivors = [effect('unrelated', 'swiftness'), effect('protection', 'aegis'), effect('regeneration', 'vigor')];
  for (const replaced of [false, true]) {
    const profile = {
      id: 'fixture',
      effects: normalizeSkillEffects(replaced ? [...survivors, effect('might', 'fury')] : survivors),
      removedEffectKeys: replaced ? [] : [skillEffectKey('boon', 'might')]
    };
    const catalog = { balanceProfilesById: new Map([[profile.id, profile]]) };
    const { facts } = describe({ catalog }, profile);
    // Match only the trigger label so the check survives changes to the duration format.
    const labelled = (name, virtue) => facts.some((fact) => fact.name === name && fact.detail?.endsWith(virtue));
    assert.equal(facts.length, replaced ? 3 : 2);
    assert.equal(labelled('Fury', 'Justice'), replaced);
    assert.ok(labelled('Vigor', 'Resolve'));
    assert.ok(labelled('Aegis', 'Courage'));
  }
});

test("opening Justice and using its page grant each trait's replacement boon", () => {
  // A same-name replacement shows both traits deliver the patched payload rather than a fixed boon.
  const edit = {
    ...remove('boon', 'might'),
    addEffects: [{ type: 'boon', name: 'might', boon: 'fury', stacks: 1, duration: 3 }]
  };
  const traits = [TRAIT.INSPIRED_VIRTUE, TRAIT.LEGENDARY_LORE];
  const result = run(
    { [TRAIT.INSPIRED_VIRTUE]: edit, [TRAIT.LEGENDARY_LORE]: edit },
    'Firebrand',
    [SKILL.TOME_OF_JUSTICE, SKILL.SEARING_SPELL],
    traits
  );
  for (const trait of traits) {
    const grants = result.resolvedEvents.filter((event) => event.type === 'buff' && event.traitId === trait);
    assert.deepEqual(
      grants.map((event) => event.kind),
      ['fury']
    );
  }
});

test('Willbender window removal preserves sibling durations, flames, and activation boons', () => {
  const result = run(
    {},
    'Willbender',
    ['Rushing Justice', 'Flowing Resolve', { type: 'wait', durationMs: 1500 }],
    [TRAIT.HOLY_RECKONING],
    {},
    {
      [SKILL.RUSHING_JUSTICE]: { sideEffects: { virtue: remove('buff', 'justice') } },
      [SKILL.FLOWING_RESOLVE]: {
        sideEffects: { virtue: { effects: [{ type: 'buff', name: 'resolve', duration: 2 }] } }
      }
    }
  );
  assert.equal(result.planningState.profession[STATE.JUSTICE_UNTIL], 0);
  assert.equal(has(result, 'buff', 'kind', 'willbender-justice'), false);
  assert.equal(result.events.find((event) => event.type === 'buff' && event.kind === 'willbender-resolve').duration, 2);
  assert.ok(has(result, 'buff', 'kind', 'fury'));
  assert.ok(has(result, 'damage', 'skillName', 'Willbender Flames'));
});

test('Tyrant window removal never restores the base Justice duration', () => {
  const result = run(
    { [TRAIT.TYRANTS_MOMENTUM]: remove('buff', 'justice') },
    'Willbender',
    ['Rushing Justice'],
    [TRAIT.TYRANTS_MOMENTUM]
  );
  assert.equal(result.planningState.profession[STATE.JUSTICE_UNTIL], 0);
  assert.ok(has(result, 'buff', 'kind', 'lethal-tempo'));
});

test('Lethal Tempo removal suppresses scheduler and resolver stacks without removing virtue windows', () => {
  const result = run({ [TRAIT.LETHAL_TEMPO]: remove('buff', 'lethal-tempo') }, 'Willbender', [
    'Rushing Justice',
    { type: 'wait', durationMs: 5000 }
  ]);
  for (const state of [result.planningState.profession, result.planningState.profession]) {
    assert.equal(state[STATE.LETHAL_TEMPO].count, 0);
    assert.equal(state[STATE.LETHAL_TEMPO].expiresAt, 0);
  }

  assert.equal(has(result, 'buff', 'kind', 'lethal-tempo'), false);
  assert.equal(has(result, 'proc', 'name', 'Lethal Tempo'), false);
  assert.ok(has(result, 'buff', 'kind', 'willbender-justice'));
});

test('Phoenix activation removal cannot select triggered Alacrity', () => {
  const result = run(
    { [TRAIT.PHOENIX_PROTOCOL]: remove('boon', 'alacrity') },
    'Willbender',
    ['Flowing Resolve', { type: 'wait', durationMs: 5100 }],
    [TRAIT.PHOENIX_PROTOCOL]
  );
  const boons = result.events.filter((event) => event.type === 'buff' && event.kind === 'alacrity');
  assert.ok(boons.length > 0);
  assert.ok(boons.every((event) => event.duration === 1));
});

test('removed Willbender Flames schedules no strike or Searing Pact reaction', () => {
  const result = run(
    {},
    'Willbender',
    ['Rushing Justice', { type: 'wait', durationMs: 5000 }],
    [TRAIT.SEARING_PACT],
    {},
    { [SKILL.WILLBENDER_FLAMES_ID_62618]: remove('strike', 'Strike') }
  );
  assert.equal(has(result, 'damage', 'skillName', 'Willbender Flames'), false);
  assert.equal(has(result, 'condition', 'skillName', 'Searing Pact'), false);
  assert.ok(has(result, 'buff', 'kind', 'willbender-justice'));
});

test('Inspired Virtue removal cannot substitute the next boon', () => {
  const result = run(
    { [TRAIT.INSPIRED_VIRTUE]: remove('boon', 'might') },
    'Core',
    ['Virtue of Justice'],
    [TRAIT.INSPIRED_VIRTUE]
  );
  assert.equal(
    result.events.some((event) => event.type === 'buff' && event.sourceId === TRAIT.INSPIRED_VIRTUE),
    false
  );
});

test('Protector strike removal preserves the independently patched protection cadence', () => {
  const result = run(
    {},
    'Core',
    ['Shelter', { type: 'wait', durationMs: 3000 }],
    [TRAIT.PROTECTORS_RESTORATION],
    {},
    {
      [SKILL.LESSER_SYMBOL_OF_PROTECTION]: {
        ...remove('strike', 'Strike'),
        effects: [{ type: 'boon', name: 'protection', duration: { from: 1, to: 3 } }]
      }
    }
  );
  assert.equal(has(result, 'damage', 'skillName', 'Lesser Symbol of Protection'), false);
  assert.ok(
    result.events.some((event) => event.type === 'buff' && event.kind === 'protection' && event.duration === 3)
  );
});

test('an empty Protector proc owns neither cooldown nor a proc row', () => {
  const result = run(
    {},
    'Core',
    ['Shelter'],
    [TRAIT.PROTECTORS_RESTORATION],
    {},
    {
      [SKILL.LESSER_SYMBOL_OF_PROTECTION]: {
        removeEffects: [
          { type: 'strike', name: 'Strike' },
          { type: 'boon', name: 'protection' }
        ]
      }
    }
  );
  assert.equal(observedRuntime(result).cooldownController.readyAt(SKILL.LESSER_SYMBOL_OF_PROTECTION), undefined);
  assert.equal(
    result.procSteps.some((step) => step.skill === 'Lesser Symbol of Protection'),
    false
  );
  assert.equal(has(result, 'proc', 'name', 'Lesser Symbol of Protection'), false);
});

test('Soaring Devastation strike removal preserves immobilization', () => {
  const result = run(
    { [TRAIT.SOARING_DEVASTATION]: remove('strike', 'Strike') },
    'Dragonhunter',
    ['Wings of Resolve'],
    [TRAIT.SOARING_DEVASTATION]
  );
  assert.equal(has(result, 'damage', 'name', 'Wings of Resolve - Soaring Devastation'), false);
  assert.ok(has(result, 'condition', 'condition', 'Immobilized'));
});

for (const [type, name] of [
  ['buff', 'ashes-of-the-just'],
  ['condition', 'Burning']
]) {
  test(`Ashes ${type} removal preserves Might and page spending without granting charges`, () => {
    const result = run(
      {},
      'Firebrand',
      ['Tome of Justice', 'Epilogue: Ashes of the Just'],
      [],
      {},
      type === 'buff'
        ? { [SKILL.ASHES_OF_THE_JUST]: { sideEffects: { grant: remove(type, name) } } }
        : { [ashesBurningSkill.id]: remove(type, name) }
    );
    assert.equal(has(result, 'buff', 'kind', 'ashes-of-the-just'), false);
    assert.deepEqual(result.planningState.profession[STATE.ASHES].grants, []);
    assert.equal(result.planningState.profession[STATE.TOME_PAGES].value, 7);
    assert.ok(has(result, 'buff', 'kind', 'might'));
  });
}

test('Radiant Forge removal leaves no active form, expiry, or exit flip', () => {
  const result = run(
    {},
    'Luminary',
    ['Enter Radiant Forge'],
    [],
    {},
    { [SKILL.ENTER_RADIANT_FORGE]: remove('buff', 'radiant-forge') }
  );
  for (const state of [result.planningState.profession, result.planningState.profession]) {
    assert.equal(state[STATE.RADIANT_FORGE], false);
    assert.equal(state[STATE.RADIANT_FORGE_ENDS_AT], 0);
  }

  assert.equal(result.planningState.profession[STATE.AVAILABLE_FLIPS][SKILL.EXIT_RADIANT_FORGE], undefined);
});

test('Radiant Justice strike removal preserves delayed Vulnerability', () => {
  const result = run(
    {},
    'Luminary',
    ['Radiant Justice', 'Enter Radiant Forge', 'Dazzling Hammer', { type: 'wait', durationMs: 1200 }],
    [],
    {},
    { [SKILL.DAZZLING_HAMMER]: remove('strike', 'Radiant Justice Strike') }
  );
  assert.equal(has(result, 'damage', 'name', 'Dazzling Hammer - Radiant Justice Impact'), false);
  assert.ok(
    result.events.some(
      (event) => event.type === 'condition' && event.condition === 'Vulnerability' && event.stacks === 8
    )
  );
});

test('Glaring Burst support removal preserves shared Vulnerability', () => {
  const result = run(
    {},
    'Luminary',
    ['Enter Radiant Forge', 'Luminous Staff', 'Glaring Burst'],
    [],
    {},
    { [SKILL.GLARING_BURST]: remove('boon', 'regeneration') }
  );
  assert.equal(
    result.events.some(
      (event) => event.type === 'buff' && event.skillName === 'Glaring Burst' && event.kind === 'regeneration'
    ),
    false
  );
  assert.ok(
    result.events.some(
      (event) =>
        event.type === 'condition' && event.skillName === 'Glaring Burst' && event.condition === 'Vulnerability'
    )
  );
});

test('required profile fields fail contextually and selected catalogs cannot fall through', () => {
  const profile = guardianCatalog.balanceProfilesById.get(TRAIT.LETHAL_TEMPO);
  // Resolved profiles carry their own source, so diagnostics need no runtime context.
  const balanceDataContext = { professionId: 'guardian', patchId: 'malformed' };
  for (const maximumStacks of [undefined, null, '5', NaN]) {
    const catalog = {
      balanceProfilesById: new Map([[TRAIT.LETHAL_TEMPO, { ...profile, maximumStacks, balanceDataContext }]]),
      balanceDataContext
    };
    assert.throws(
      () => lethalTempoParameters(catalog, { catalog }),
      /profession=guardian patch=malformed.*maximumStacks/
    );
  }

  assert.throws(
    () => lethalTempoParameters({ balanceProfilesById: new Map() }, { catalog: { balanceProfilesById: new Map() } }),
    /missing required profile/
  );
});

test('patched resource caps and zero recurrence survive initialization and presentation', () => {
  const edits = {
    [TRAIT.PURITY_OF_WORD]: {
      fields: { maximumStacks: { from: 8, to: 2 }, pulseInterval: 0 }
    }
  };
  const result = run(edits, 'Firebrand', [
    'Tome of Justice',
    'Chapter 1: Searing Spell',
    { type: 'wait', durationMs: 20000 }
  ]);
  assert.equal(result.planningState.profession[STATE.TOME_PAGES].maximum, 2);
  assert.equal(result.planningState.profession[STATE.TOME_PAGES].value, 1);
  assert.equal(result.planningState.profession[STATE.TOME_PAGES].nextAt, Infinity);
  const catalog = applyBalanceProfilePatch(guardianCatalog, { balanceProfiles: edits });
  assert.equal(firebrandUi.resourceViews({ catalog, config: {} })[0].maximum, 2);
  const tempoCatalog = applyBalanceProfilePatch(guardianCatalog, {
    balanceProfiles: { [TRAIT.LETHAL_TEMPO]: { fields: { maximumStacks: { from: 5, to: 2 } } } }
  });
  assert.equal(willbenderBuffPolicies(tempoCatalog).find((effect) => effect.kind === 'lethal-tempo').maximumStacks, 2);
  assert.equal(guardianCatalog.balanceProfilesById.get(TRAIT.LETHAL_TEMPO).maximumStacks, 5);
});

// One patched multiplier must lengthen the consecration field and both of its repeated payloads together.
test('Master of Consecrations duration patches extend the field and its pulses together', () => {
  const simulate = (balanceProfiles, traits) =>
    run(balanceProfiles, 'Core', ['Purging Flames', { type: 'wait', durationMs: 9000 }], traits);
  const baseline = simulate({}, []);
  const patched = simulate(
    { [TRAIT.MASTER_OF_CONSECRATIONS]: { fields: { durationMultiplier: { from: 1.4, to: 1.2 } } } },
    [TRAIT.MASTER_OF_CONSECRATIONS]
  );
  const action = (simulation) => simulation.events.find((event) => event.type === 'action').comboFields[0].duration;
  const packets = (simulation, type) =>
    simulation.events.filter((event) => event.type === type && event.skillId === SKILL.PURGING_FLAMES);
  assert.equal(action(patched), action(baseline) * 1.2);
  // A fifth of the five-second field adds one more one-second strike and Burning pulse.
  for (const type of ['damage', 'condition'])
    assert.equal(packets(patched, type).length, packets(baseline, type).length + 1);
});

// One patched Writ value must lengthen the field and every periodic payload together, never either one alone.
test('Writ duration patches extend the symbol field and its periodic pulses together', () => {
  const simulate = (balanceProfiles, traits) =>
    run(balanceProfiles, 'Core', ['Symbol of Faith', { type: 'wait', durationMs: 8000 }], traits, {
      primaryWeapon: 'Mace'
    });
  const baseline = simulate({}, []);
  const patched = simulate({ [TRAIT.WRIT_OF_PERSISTENCE]: { fields: { durationExtension: { from: 2, to: 1 } } } }, [
    TRAIT.WRIT_OF_PERSISTENCE
  ]);
  const lifetime = (simulation) => {
    const field = simulation.events.find((event) => event.type === 'combo_field');
    return field.expiresAt - field.at;
  };

  const packets = (simulation, type) =>
    simulation.events.filter((event) => event.type === type && event.skillId === SKILL.SYMBOL_OF_FAITH);
  assert.equal(lifetime(patched), lifetime(baseline) + 1);
  // One added second holds one more one-second pulse of both the strike and its Regeneration.
  for (const type of ['damage', 'buff'])
    assert.equal(packets(patched, type).length, packets(baseline, type).length + 1);
});

test('deleted Justice Burning preserves the Willbender cycle trigger and its surviving rewards', () => {
  // A single initialized cycle proves that deleting Burning does not suppress the trigger that precedes it.
  const { triggers, extend } = captureTriggerPoint(willbenderVirtueTriggered);
  const profession = withPatchPreview(guardianProfession, {
    id: 'justice-removal',
    label: 'Justice removal',
    professions: {
      guardian: {
        skills: {
          [SKILL.JUSTICE]: { sideEffects: { justice: remove('condition', 'Burning (active)') } }
        }
      }
    }
  });
  const result = runGuardian(
    [{ type: 'wait', durationMs: 2000 }],
    {
      specialization: 'Willbender',
      patchId: 'justice-removal'
    },
    {
      profession,
      extend,
      initialize(runtime) {
        const state = runtime.profession.specialization.state;
        state.justiceUntil = 2;
        state.virtueHitCounts.justice = 4;
        runtime.effects.emit({
          kind: 'packet',
          event: {
            type: 'damage',
            at: 1,
            actorType: 'player',
            source: 'guardian',
            sourceId: SKILL.ORB_OF_WRATH,
            skillId: SKILL.ORB_OF_WRATH,
            skillName: 'Orb of Wrath',
            activationId: 'justice-hit',
            coefficient: 1,
            weaponStrengthProfileId: 'weapon.scepter'
          }
        });
      }
    }
  );
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(
    triggers.map(({ virtue, cause }) => [virtue, cause.activationId]),
    [['justice', 'justice-hit']]
  );
  assert.equal(observedRuntime(result).profession.specialization.state.virtueHitCounts.justice, 0);
  assert.equal(
    result.resolvedEvents.some((event) => event.type === 'condition' && event.skillId === SKILL.WILLBENDER_JUSTICE),
    false
  );
  assert.deepEqual(
    result.resolvedEvents.filter((event) => event.kind === 'lethal-tempo').map((event) => event.activationId),
    ['justice-hit']
  );
});

test('Dragonhunter passive Crippled depends on emitted Burning and each surviving payload retains hit attribution', () => {
  // Cross one passive threshold with a single accepted hit to isolate the dependency between the two payloads.
  for (const removed of ['none', 'burning', 'crippled']) {
    const skills = {
      ...(removed === 'burning'
        ? { [SKILL.JUSTICE]: { sideEffects: { justice: remove('condition', 'Burning (passive)') } } }
        : {}),
      ...(removed === 'crippled' ? { [SKILL.SPEAR_OF_JUSTICE]: remove('condition', 'Crippled (passive)') } : {})
    };
    const profession = withPatchPreview(guardianProfession, {
      id: 'passive-removal',
      label: 'Passive removal',
      professions: { guardian: { skills } }
    });
    const result = runGuardian(
      [{ type: 'wait', durationMs: 2000 }],
      {
        specialization: 'Dragonhunter',
        patchId: 'passive-removal'
      },
      {
        profession,
        initialize(runtime) {
          runtime.profession.core.justiceHitCount = 4;
          runtime.effects.emit({
            kind: 'packet',
            event: {
              type: 'damage',
              at: 1,
              actorType: 'player',
              source: 'guardian',
              sourceId: SKILL.ORB_OF_WRATH,
              skillId: SKILL.ORB_OF_WRATH,
              skillName: 'Orb of Wrath',
              activationId: 'passive-hit',
              coefficient: 1,
              weaponStrengthProfileId: 'weapon.scepter'
            }
          });
        }
      }
    );
    assert.deepEqual(result.warnings, []);
    const applications = result.resolvedEvents.filter(
      (event) => event.type === 'condition' && event.skillId === SKILL.SPEAR_OF_JUSTICE
    );
    assert.deepEqual(
      applications.map((event) => event.condition),
      removed === 'burning' ? [] : removed === 'crippled' ? ['Burning'] : ['Burning', 'Crippled']
    );
    assert.ok(applications.every((event) => event.activationId === 'passive-hit'));
    assert.equal(observedRuntime(result).profession.core.justiceHitCount, removed === 'burning' ? 4 : 0);
  }
});

test('Light Aura removal prevents its window and Sovereign detonation', () => {
  const result = run(
    { [TRAIT.SOVEREIGN_OF_LIGHT]: remove('aura', 'Light Aura') },
    'Luminary',
    ['Enter Radiant Forge', 'Radiant Resolve'],
    [TRAIT.SOVEREIGN_OF_LIGHT],
    {},
    { [SKILL.RADIANT_RESOLVE]: remove('aura', 'Light Aura') }
  );
  assert.equal(result.planningState.profession[STATE.LIGHT_AURA_UNTIL], 0);
  assert.equal(has(result, 'damage', 'skillName', 'Sovereign of Light'), false);
});

test('Effulgent strike and control deletions preserve the other packet and consume the window', () => {
  for (const [type, name, survivor] of [
    ['strike', 'Strike', 'control'],
    ['control', 'Control', 'damage']
  ]) {
    const result = run(
      {},
      'Luminary',
      ['Effulgent Stance', 'Whirling Wrath', 'Strike', 'Vengeful Strike', { type: 'wait', durationMs: 5000 }],
      [],
      { primaryWeapon: 'Greatsword', boons: { quickness: true } },
      { [SKILL.EFFULGENT_STANCE]: remove(type, name) }
    );
    const effects = result.events.filter(
      (event) => event.skillId === SKILL.EFFULGENT_STANCE_DAMAGE && ['damage', 'control'].includes(event.type)
    );
    assert.deepEqual(
      effects.map((event) => event.type),
      [survivor]
    );
    const state = observedRuntime(result).profession.specialization.state;
    assert.equal(state.effulgentStacks, 0);
    assert.equal(state.effulgentActiveUntil, 0);
  }
});
