/** Missing faction switches replay as real casts, including the selected trait's endurance reward. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { reconstructEvtcRotation } from '#gw2/integrations/logs/evtc/rotation/index.js';
import { restoreVindicatorAllianceTactics } from '#gw2/integrations/logs/evtc/rotation/professions/revenant/vindicator.js';
import { ROTATION_PROFILES } from '#gw2/integrations/logs/shared/rotation/profiles.js';
import { REVENANT_SKILL_IDS as ID, REVENANT_TRAIT_IDS as TRAIT } from '#gw2/professions/revenant/data/ids.js';
import { revenantCatalog } from '#gw2/professions/revenant/profession.js';
import { PROFESSION_STATE_IDS as STATE } from '#gw2/professions/state-ids.js';
import { event, log, EVTC_FIXTURE_PLAYER as PLAYER } from '#tests/helpers/evtc-fixture.js';
import { evtcReconstructionContext } from '#tests/helpers/evtc-reconstruction-context.js';
import { runRevenant } from '#tests/helpers/revenant-simulation.js';

const profile = ROTATION_PROFILES.find((candidate) => candidate.specializationId === 'vindicator');
const action = (skillId, index) => ({
  rawSkillId: skillId,
  rawName: revenantCatalog.skillsById.get(skillId).name,
  start: 1000 + index * 4000,
  end: 1000 + index * 4000,
  eventIndex: index,
  status: 'instant',
  evidence: 'animation'
});
const context = (ids) =>
  evtcReconstructionContext({
    log: log(),
    playerAddress: PLAYER,
    profile,
    catalog: revenantCatalog,
    recordedActions: ids.map(action)
  });

test('faction transitions insert a switch before its dependent skill and preserve explicit switches', () => {
  const input = context([ID.NOMADS_ADVANCE, ID.BATTLE_DANCE, ID.TREE_SONG, ID.ALLIANCE_TACTICS, ID.REAVERS_RAGE]);
  const restored = restoreVindicatorAllianceTactics(input);
  const switches = restored.filter((entry) => entry.rawSkillId === ID.ALLIANCE_TACTICS);
  assert.equal(switches.length, 2);
  assert.equal(switches[0].evidence, 'synthesized');
  assert.equal(switches[0].metadataAccurate, false);
  assert.ok(restored.indexOf(switches[0]) < restored.indexOf(input.recordedActions[1]));
  assert.strictEqual(switches[1], input.recordedActions[3]);
  assert.deepEqual(restoreVindicatorAllianceTactics({ ...input, recordedActions: restored }), restored);
});

test('ordinary legend swaps preserve faction and independent F4 casts do not establish one', () => {
  const input = context([
    ID.ALLIANCE_TACTICS,
    ID.TREE_SONG,
    ID.SWAP_LEGENDS,
    ID.ARCHEMORUS_STRIKE,
    ID.SWAP_LEGENDS,
    ID.BATTLE_DANCE
  ]);
  assert.deepEqual(restoreVindicatorAllianceTactics(input), input.recordedActions);
  assert.deepEqual(
    restoreVindicatorAllianceTactics({ ...context([ID.BATTLE_DANCE]), profile: { specializationId: 'herald' } }),
    context([ID.BATTLE_DANCE]).recordedActions
  );
});

test('simultaneous explicit F3 precedes the skill it enables without a duplicate endurance trigger', () => {
  const input = context([ID.NOMADS_ADVANCE, ID.TREE_SONG, ID.ALLIANCE_TACTICS]);
  const explicit = {
    ...input.recordedActions[2],
    start: input.recordedActions[1].start,
    end: input.recordedActions[1].start
  };
  const restored = restoreVindicatorAllianceTactics({
    ...input,
    recordedActions: [...input.recordedActions.slice(0, 2), explicit]
  });
  assert.equal(restored.filter((entry) => entry.rawSkillId === ID.ALLIANCE_TACTICS).length, 1);
  assert.ok(restored.indexOf(explicit) < restored.indexOf(input.recordedActions[1]));
  assert.equal(
    restored.some((entry) => entry.evidence === 'synthesized'),
    false
  );
});

function animation(skillId, start, source = PLAYER) {
  return [
    event({ source, time: start, skillId, stateChange: 67, value: 500 }),
    event({ source, time: start + 500, skillId, stateChange: 68, value: 500, activation: 3 })
  ];
}

function fixture(events) {
  return log({
    agents: [{ ...log().agents[0], profession: 9, elite: 69 }],
    skills: [ID.SELFISH_SPIRIT, ID.TREE_SONG, ID.ALLIANCE_TACTICS].map((id) => ({
      id,
      name: revenantCatalog.skillsById.get(id).name
    })),
    events: [event({ time: 900, stateChange: 1 }), ...events, event({ time: 6000, stateChange: 2 })]
  });
}

test('reconstructed Alliance Tactics unlocks the faction skill and grants Balance in Discord endurance once', () => {
  const imported = reconstructEvtcRotation(
    fixture([...animation(ID.SELFISH_SPIRIT, 1000), ...animation(ID.TREE_SONG, 3000)]),
    revenantCatalog
  );
  const config = {
    specialization: 'Vindicator',
    selectedLegends: ['LegendaryAlliance', 'LegendaryAssassin'],
    startingLegend: 'LegendaryAlliance',
    initialEnergy: 100,
    initialEndurance: 0
  };
  const baseline = runRevenant(imported.rotation, config);
  const rewarded = runRevenant(imported.rotation, { ...config, selectedTraitIds: [TRAIT.BALANCE_IN_DISCORD] });
  assert.deepEqual(baseline.warnings, []);
  assert.deepEqual(rewarded.warnings, []);
  assert.equal(rewarded.planningState.profession[STATE.ALLIANCE_FACTION], 'Kurzick');
  assert.equal(
    rewarded.planningState.profession[STATE.ENDURANCE].value - baseline.planningState.profession[STATE.ENDURANCE].value,
    revenantCatalog.skillsById.get(ID.ALLIANCE_TACTICS).resourceGain
  );
  assert.ok(imported.warnings.some((warning) => /Alliance Tactics/.test(warning)));
});

test('trait snapshots, Luxon damage buffs, and another player do not invent faction switches', () => {
  const imported = reconstructEvtcRotation(
    fixture([
      event({ skillId: 62863, stateChange: 18, target: PLAYER, value: 2147483647 }),
      event({ skillId: 81390, stateChange: 69, target: PLAYER, value: 10000 }),
      ...animation(ID.SELFISH_SPIRIT, 1100),
      ...animation(ID.TREE_SONG, 3000, 0x9000n)
    ]),
    revenantCatalog
  );
  assert.equal(
    imported.rotation.some((entry) => entry.skillId === ID.ALLIANCE_TACTICS),
    false
  );
});
