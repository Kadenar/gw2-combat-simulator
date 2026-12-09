import assert from 'node:assert/strict';
import test from 'node:test';

import {
  describeSimulationSkill,
  maximumBonusFact,
  simulationEffectFacts,
  traitSkillTooltip,
  traitTooltip
} from '#gw2/app/shared/simulation-tooltip.js';
import { BOON } from '#gw2/platform/constants.js';
import { createCanonicalCatalog } from '#gw2/platform/skills/catalog.js';
import { createCatalogNormalizer } from '#gw2/platform/skills/validation.js';
import { evokerTooltips } from '#gw2/professions/elementalist/app/tooltips/evoker.js';
import { pistolSkillTooltip } from '#gw2/professions/elementalist/app/tooltips/pistol.js';
import { ELEMENTALIST_SKILL_IDS } from '#gw2/professions/elementalist/data/ids.js';
import { guardianZealTooltips } from '#gw2/professions/guardian/app/tooltips/zeal.js';
import { GUARDIAN_SKILL_IDS, GUARDIAN_TRAIT_IDS } from '#gw2/professions/guardian/data/ids.js';
import { revenantTooltips } from '#gw2/professions/revenant/app/tooltips.js';
import { antiquaryTooltips } from '#gw2/professions/thief/app/tooltips/antiquary.js';
import { THIEF_SKILL_IDS, THIEF_TRAIT_IDS } from '#gw2/professions/thief/data/ids.js';

// Synthetic artifact packets distinguish final-hit scaling and qualifying durations without changing base data.
test('artifact tabs project selected enhancements and retain unrelated conditions and shared charge facts', () => {
  const skill = {
    id: THIEF_SKILL_IDS.METAL_LEGION_GUITAR,
    name: 'Fixture artifact',
    duration: 6,
    antiquaryStealthAttackCharges: 1,
    maximumStacks: 3,
    effects: [
      {
        type: 'strike',
        ticks: [
          { atMs: 0, coefficient: 0.4 },
          { atMs: 1, coefficient: 0.6 }
        ]
      },
      { type: 'strike', coefficient: 0.5, metadata: { packetKind: 'thief.metal-legion-guitar-final-smash' } },
      { type: 'condition', ticks: [{ atMs: 0, condition: 'Confusion', duration: 3, stacks: 1 }] },
      { type: 'condition', condition: 'Bleeding', duration: 2, stacks: 1 }
    ]
  };
  const profile = { guitarFactor: 1.5, guitarFinalFactor: 2, guitarConfusionDurationMultiplier: 2, duration: 9 };
  const context = {
    catalog: {
      skillsById: new Map([[skill.id, skill]]),
      balanceProfilesById: new Map([[THIEF_TRAIT_IDS.METICULOUS_CUSTODIAN, profile]])
    }
  };
  const original = structuredClone({ skill, profile });
  const describe = () => antiquaryTooltips.skills[skill.id](context, skill);
  const model = describe();
  const [base, enhanced] = model.factTabs;
  const details = (facts) => facts.map((fact) => fact.detail);
  const expected = simulationEffectFacts([
    {
      type: 'strike',
      ticks: [
        { atMs: 0, coefficient: 0.6 },
        { atMs: 1, coefficient: 0.9 }
      ]
    },
    { type: 'strike', coefficient: 1 },
    { type: 'condition', condition: 'Confusion', duration: 6, stacks: 1 },
    skill.effects[3]
  ]).facts;
  assert.deepEqual(details(enhanced.facts.slice(0, -1)), details(expected));
  assert.equal(enhanced.facts.at(-1).detail, `${profile.duration}s`);
  assert.equal(base.facts.at(-1).detail, `${skill.duration}s`);
  assert.deepEqual({ skill, profile }, original);

  profile.guitarConfusionDurationMultiplier = 3;
  const patched = describe();
  assert.deepEqual(patched.factTabs[0], base);
  assert.deepEqual(patched.factSections, model.factSections);
  assert.equal(patched.factTabs[1].facts[2].detail, '9s');
  assert.deepEqual(patched.factTabs[1].facts[3], enhanced.facts[3]);
});

// Additional trait packets belong only to the enhanced variant; charge counts remain shared.
test('artifact tabs add selected trait payloads without changing the ordinary attack', () => {
  const skill = {
    id: THIEF_SKILL_IDS.CHAK_SHIELD,
    name: 'Fixture artifact',
    duration: 4,
    refundCharges: 2,
    maximumStacks: 5,
    effects: [{ type: 'strike', coefficient: 0.4 }]
  };
  const profile = { duration: 7, chakFactor: 1, effects: [{ type: 'strike', coefficient: 0.7 }] };
  const context = {
    catalog: {
      skillsById: new Map([[skill.id, skill]]),
      balanceProfilesById: new Map([[THIEF_TRAIT_IDS.METICULOUS_CUSTODIAN, profile]])
    }
  };
  const original = structuredClone({ skill, profile });
  const model = antiquaryTooltips.skills[skill.id](context, skill);
  const [base, enhanced] = model.factTabs;
  assert.deepEqual(base.facts.slice(0, -1), simulationEffectFacts(skill.effects).facts);
  assert.deepEqual(enhanced.facts.slice(0, -1), simulationEffectFacts([...skill.effects, ...profile.effects]).facts);
  assert.deepEqual({ skill, profile }, original);
});

// Bullet bonuses remain additional sections, even when they share a condition with the normal hit.
test('pistol cards separate ordinary effects and each consumed bullet without mutating the skill', () => {
  const base = { type: 'condition', condition: 'Bleeding', stacks: 2, duration: 7 };
  const bonus = { ...base, name: 'Internal payload', stacks: 4, duration: 3 };
  const boon = { type: 'boon', boon: 'Might', stacks: 2, duration: 9 };
  const skill = { id: 'fixture', effects: [base] };
  const saved = structuredClone(skill);
  const fact = { name: 'Fixture limit', detail: '2' };
  const describe = pistolSkillTooltip('Fixture', () => [
    { element: 'Earth', effects: [bonus], facts: [fact] },
    { element: 'Fire', effects: [boon] },
    { element: 'Water', description: 'Fixture explanation' }
  ]);
  const model = describe({}, skill);
  assert.deepEqual(model.facts, simulationEffectFacts([base]).facts);
  assert.deepEqual(model.factSections[0].facts, [
    fact,
    ...simulationEffectFacts([{ ...bonus, name: undefined }]).facts
  ]);
  assert.deepEqual(model.factSections[1].facts, simulationEffectFacts([boon]).facts);
  assert.deepEqual(model.factSections[2].facts, []);
  assert.equal(model.factSections[2].description, 'Fixture explanation');
  assert.equal(new Set(model.factSections.map(({ label }) => label)).size, model.factSections.length);
  assert.deepEqual(skill, saved);
  assert.equal(model.incomplete, false);
  const unsupported = pistolSkillTooltip('', () => [{ element: 'Earth', effects: [{ type: 'custom' }] }]);
  assert.equal(unsupported({}, skill).incomplete, true);
});

// Synthetic payloads exercise familiar selection and tier projection independently of authored balance values.
test('familiar cards select alternative strikes, share conditions and combine compatible boon grants', () => {
  const { normalizeSkillEffects } = createCatalogNormalizer(createCanonicalCatalog());
  const ordinary = { type: 'strike', coefficient: 0.7 };
  const alternate = { type: 'strike', coefficient: 0.2 };
  const condition = { type: 'condition', condition: 'Bleeding', stacks: 2, duration: 4 };
  const might = { type: 'boon', name: 'Fox Might', boon: BOON.MIGHT, stacks: 2, duration: 6 };
  const extra = { ...might, name: 'Fox Fire Bonus', stacks: 4 };
  const fury = { type: 'boon', name: 'Fox Fury', boon: BOON.FURY, stacks: 1, duration: 3 };
  const skill = {
    id: 'fixture',
    mightTierThreshold: 7,
    effects: [1, 2, 3].flatMap((tier) => [
      { ...ordinary, name: `Tier ${tier}`, coefficient: ordinary.coefficient * tier },
      { ...alternate, name: `Fire Tier ${tier}`, coefficient: alternate.coefficient * tier },
      { ...condition, name: `Tier ${tier}` }
    ]),
    sideEffects: [
      {
        on: 'castCommit',
        do: { type: 'fixture.boons', id: 'boons', effects: normalizeSkillEffects([might, extra, fury]) }
      }
    ]
  };
  const saved = structuredClone(skill);
  const context = { catalog: { skillsById: new Map([[skill.id, skill]]) } };
  const describe = (evokerElement) =>
    evokerTooltips.skills[ELEMENTALIST_SKILL_IDS.FOXS_FURY](context, skill, undefined, {
      specializations: [],
      evokerElement
    });
  for (const element of ['Air', 'Fire', 'Earth']) {
    const result = describe(element);
    const strike = element === 'Fire' ? alternate : ordinary;
    assert.deepEqual(
      result.factTabs.map(({ facts }) => facts),
      [1, 2, 3].map(
        (tier) => simulationEffectFacts([{ ...strike, coefficient: strike.coefficient * tier }, condition]).facts
      )
    );
    assert.deepEqual(
      result.facts,
      simulationEffectFacts(
        [{ ...might, stacks: might.stacks + (element === 'Fire' ? extra.stacks : 0) }, fury].map((effect) => ({
          ...effect,
          name: undefined,
          audience: { recipients: 'party', maximumRecipients: 5 }
        }))
      ).facts
    );
  }

  const labels = describe('Fire').factTabs.map(({ label }) => label);
  skill.mightTierThreshold = 4;
  assert.notDeepEqual(
    describe('Fire').factTabs.map(({ label }) => label),
    labels
  );
  skill.mightTierThreshold = saved.mightTierThreshold;
  assert.deepEqual(skill, saved);
  extra.duration = 2;
  skill.sideEffects[0].do.effects = normalizeSkillEffects([might, extra, fury]);
  assert.deepEqual(
    describe('Fire').facts,
    simulationEffectFacts(
      [might, extra, fury].map((effect) => ({
        ...effect,
        name: undefined,
        audience: { recipients: 'party', maximumRecipients: 5 }
      }))
    ).facts
  );
});

// A trait's rate and another effect's stack limit can change independently between patches.
test('capped trait bonuses use the selected rate and the owning effect limit', () => {
  const trait = { id: 'trait' };
  const describe = traitTooltip('', [maximumBonusFact('rate', 'limit', 'Bonus', String, 'buff')]);
  function bonus(rate, limit) {
    const balanceProfilesById = new Map([
      [trait.id, { ...trait, rate, limit: 1 }],
      ['buff', { id: 'buff', limit }]
    ]);
    return describe({ catalog: { balanceProfilesById } }, trait).facts[0].detail;
  }

  assert.equal(bonus(3, 4), '12');
  assert.equal(bonus(2, 5), '10');
});

// Patches can add effects to either the invoking trait or its symbol.
test('symbol tooltips preserve trait effects, group matching pulses, and flag unsupported effects', () => {
  const trait = { id: 'fixture', threshold: 0.5, damageIncrease: 0.1 };
  const ownEffect = { type: 'control', controlKind: 'Stun' };
  const strike = { type: 'strike', coefficient: 1, applications: 3, intervalMs: 1000 };
  const condition = { type: 'condition', condition: 'Bleeding', duration: 4 };
  const unsupported = { type: 'custom', eventType: 'proc', event: { procType: 'fixture' } };

  for (const [traitId, skillId] of [
    [GUARDIAN_TRAIT_IDS.ZEALOTS_RESOLUTION, GUARDIAN_SKILL_IDS.LESSER_SYMBOL_OF_RESOLUTION],
    [GUARDIAN_TRAIT_IDS.FURIOUS_FOCUS, GUARDIAN_SKILL_IDS.LESSER_SYMBOL_OF_BLADES]
  ]) {
    function describe(effects, traitEffects = [ownEffect]) {
      const catalog = {
        balanceProfilesById: new Map([[trait.id, { ...trait, effects: traitEffects }]]),
        skillsById: new Map([[skillId, { id: skillId, name: 'Fixture symbol', effects }]])
      };
      return guardianZealTooltips[traitId]({ catalog }, trait);
    }

    const grouped = describe([strike, { ...condition, applications: 3, intervalMs: 1000 }]);
    const ownFact = simulationEffectFacts([ownEffect]).facts[0];
    assert.deepEqual(
      grouped.facts.find((fact) => fact.name === ownFact.name),
      ownFact
    );
    assert.deepEqual(
      grouped.factSections[0].facts,
      simulationEffectFacts([{ ...strike, applications: 1 }, condition]).facts
    );
    const mixed = describe([strike, condition]);
    assert.deepEqual(mixed.factSections[0].facts, simulationEffectFacts([strike, condition]).facts);
    assert.equal(mixed.incomplete, false);
    assert.equal(describe([unsupported]).incomplete, true);
    assert.equal(describe([strike], [unsupported]).incomplete, true);
  }
});

// A selector presents each choice's own facts under its configured tab.
test('selector tabs project the matching skills in selection order', () => {
  const selector = { id: 'selector', selector: { first: 'a', second: 'b' } };
  const skills = [
    { id: 'a', name: 'A', effects: [{ type: 'strike', coefficient: 1 }] },
    { id: 'b', name: 'B', effects: [{ type: 'condition', condition: 'Bleeding', duration: 3 }] }
  ];
  const context = { catalog: { skillsById: new Map(skills.map((skill) => [skill.id, skill])) } };
  const presentation = { traits: {} };
  const choices = skills.map((skill) => describeSimulationSkill(context, skill, presentation).facts);
  assert.ok(choices.every((facts) => facts.length > 0));
  assert.notDeepEqual(choices[0], choices[1]);
  const result = describeSimulationSkill(context, selector, presentation);
  assert.deepEqual(result.facts, []);
  assert.deepEqual(
    result.factTabs,
    Object.keys(selector.selector).map((label, index) => ({ label, facts: choices[index] }))
  );
});

// Conduit moves only form-dependent costs into tabs, including a recharge gained in form.
test('form cost tabs follow the equipped specialization and selected skill values', () => {
  const base = { id: 'fixture', name: 'Fixture', energyCost: 14, cooldown: 0, upkeepCost: 3 };
  const form = { ...base, mesmerEnergyCost: 2, mesmerRecharge: 6 };
  const describe = (skill, specialization) =>
    describeSimulationSkill({ catalog: { specializations: [] } }, skill, revenantTooltips, {
      specializations: [{ name: specialization }]
    });
  const details = (facts) => facts.map(({ detail }) => detail);
  const card = describe(form, 'Conduit');
  assert.deepEqual(
    card.factTabs.map(({ facts }) => details(facts)),
    [
      ['14', '0s'],
      ['2', '6s']
    ]
  );
  assert.deepEqual(details(card.facts), ['3']);
  const sharedRecharge = describe({ ...base, cooldown: 8, mesmerEnergyCost: 0 }, 'Conduit');
  assert.deepEqual(
    sharedRecharge.factTabs.map(({ facts }) => details(facts)),
    [['14'], ['0']]
  );
  assert.deepEqual(details(sharedRecharge.facts), ['8s', '3']);
  assert.deepEqual(describe(form, 'Herald'), describe(base, 'Conduit'));
  assert.equal(describe(base, 'Conduit').factTabs, undefined);
});

// Invoked skills share the normal effect formatter. Only a positive recharge contributes another fact.
test('trait tooltips combine trait and invoked skill facts against the supplied catalog', () => {
  const trait = { id: 'trait' };
  const ownFact = { name: 'Fixture fact', detail: 'Fixture detail' };
  const skill = { id: 'child', name: 'Child skill', effects: [{ type: 'strike', coefficient: 2 }] };
  const describe = traitSkillTooltip([skill.id], '', () => [ownFact]);
  function facts(child) {
    return describe({ catalog: { balanceProfilesById: new Map(), skillsById: new Map([[skill.id, child]]) } }, trait)
      .facts;
  }

  const expected = [ownFact, ...simulationEffectFacts(skill.effects, skill.name).facts];
  assert.deepEqual(facts({ ...skill, cooldown: 0 }), expected);
  assert.deepEqual(facts({ ...skill, effects: [] }), [ownFact]);
  const withRecharge = facts({ ...skill, cooldown: 3 });
  assert.deepEqual(withRecharge.slice(0, -1), expected);
  assert.equal(withRecharge.at(-1).internalCooldownSeconds, 3);
  assert.equal(facts({ ...skill, cooldown: 5 }).at(-1).internalCooldownSeconds, 5);
});
