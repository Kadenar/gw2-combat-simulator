// Isolated skill previews include their finite phantasm attacks while preserving summon and trait ownership.
import assert from 'node:assert/strict';
import test from 'node:test';

import { executeDamageOccurrence } from '#gw2/platform/skill-damage/run-occurrence.js';
import { createCanonicalCatalog } from '#gw2/platform/skills/catalog.js';
import { MESMER_SKILL_IDS as ID, MESMER_TRAIT_IDS as TRAIT } from '#gw2/professions/mesmer/data/ids.js';
import { mesmerProfession } from '#gw2/professions/mesmer/profession.js';
import { defineTestProfession } from '#tests/helpers/profession.js';

const occurrence = (id) => ({
  id: String(id),
  effect: { kind: 'skill', id },
  name: 'Measured summon skill',
  source: 'Skill',
  icon: '',
  unit: 'activation'
});

test('phantasm ownership requires the measured skill and respects the trait proc toggle', () => {
  const skillId = 991001;
  const profession = defineTestProfession({
    id: 'phantasm-preview',
    name: 'Phantasm preview fixture',
    catalog: createCanonicalCatalog({
      skills: [
        {
          id: skillId,
          name: 'Summon',
          castTimeMs: 0,
          effects: [{ type: 'buff', kind: 'summon', stacks: 1, duration: 1 }]
        }
      ]
    }),
    hooks: {
      buffPolicies: () => [{ kind: 'summon', maximumStacks: 1 }],
      reactions: {
        'buff.applied'(runtime, event) {
          if (event.kind !== 'summon') return;

          for (const fields of [
            { name: 'Owned phantasm', summonKind: 'phantasm', skillId },
            { name: 'Other phantasm', summonKind: 'phantasm', skillId: skillId + 1, sourceId: skillId + 1 },
            { name: 'Clone', summonKind: 'clone', skillId },
            { name: 'Trait phantasm', summonKind: 'phantasm', skillId, traitId: 991090 }
          ]) {
            runtime.effects.emit({
              kind: 'packet',
              event: {
                type: 'damage',
                damageKind: 'strike',
                at: event.at,
                source: 'Phantasm',
                sourceId: skillId,
                actorType: 'summon',
                activationId: event.activationId,
                coefficient: 1,
                weaponStrength: 1000,
                ...fields
              }
            });
          }
        }
      }
    }
  });
  for (const includeTraitProcs of [false, true]) {
    const result = executeDamageOccurrence(profession, {}, occurrence(skillId), { includeTraitProcs });
    assert.deepEqual(
      result.events.filter((event) => event.type === 'damage').map((event) => event.name),
      includeTraitProcs ? ['Owned phantasm', 'Trait phantasm'] : ['Owned phantasm']
    );
  }
});

test('Berserker previews retain player and phantasm damage without changing the build', () => {
  const config = { specialization: 'Core', weapons: ['Greatsword'], selectedTraitIds: [TRAIT.BOUNTIFUL_BLADES] };
  const saved = structuredClone(config);
  for (const includeTraitProcs of [false, true]) {
    const result = executeDamageOccurrence(mesmerProfession, config, occurrence(ID.PHANTASMAL_BERSERKER), {
      includeTraitProcs
    });
    const strikes = result.events.filter((event) => event.type === 'damage');
    assert.ok(strikes.some((event) => event.actorType === 'player' && event.damage > 0));
    assert.ok(strikes.some((event) => event.summonKind === 'phantasm' && event.damage > 0));
    assert.ok(strikes.every((event) => event.skillId === ID.PHANTASMAL_BERSERKER));
    assert.ok(strikes.every((event) => event.summonKind !== 'clone'));
  }

  assert.deepEqual(config, saved);
});

test('Chronophantasma repeats join the preview only when selected and trait procs are included', () => {
  for (const selected of [false, true]) {
    for (const includeTraitProcs of [false, true]) {
      const result = executeDamageOccurrence(
        mesmerProfession,
        {
          specialization: 'Chronomancer',
          weapons: ['Greatsword'],
          selectedTraitIds: selected ? [TRAIT.CHRONOPHANTASMA] : []
        },
        occurrence(ID.PHANTASMAL_BERSERKER),
        { includeTraitProcs }
      );
      assert.equal(
        result.events.some((event) => event.type === 'damage' && event.metadata?.chronophantasmaDamageFactor != null),
        selected && includeTraitProcs
      );
    }
  }
});
