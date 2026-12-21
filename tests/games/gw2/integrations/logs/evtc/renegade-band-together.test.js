// Band Together summons have no animation; EI identifies them from the summon visual outside the base skill's own cast.
import assert from 'node:assert/strict';
import test from 'node:test';

import { eiInstantActions } from '#gw2/integrations/logs/evtc/rotation/ei-inference.js';
import { reconstructEvtcRotation } from '#gw2/integrations/logs/evtc/rotation/index.js';
import { REVENANT_SKILL_IDS as ID } from '#gw2/professions/revenant/data/ids.js';
import { revenantCatalog } from '#gw2/professions/revenant/profession.js';
import { event, log, EVTC_FIXTURE_PLAYER as PLAYER } from '#tests/helpers/evtc-fixture.js';
import { evtcReconstructionContext } from '#tests/helpers/evtc-reconstruction-context.js';

const RAZORCLAW_EFFECT = 1;
const ICERAZOR_EFFECT = 2;
const mappings = [
  [RAZORCLAW_EFFECT, '71B04F91F9B3DF4A8954059FCFAD630E'],
  [ICERAZOR_EFFECT, 'E725FC2FD486A84EBEAC403DB4DA30DE']
].map(([skillId, guid]) => {
  const bytes = Buffer.from(guid, 'hex');
  return event({ stateChange: 46, skillId, source: bytes.readBigUInt64LE(0), target: bytes.readBigUInt64LE(8) });
});
const visual = (time, overrides = {}) => event({ time, stateChange: 60, skillId: RAZORCLAW_EFFECT, ...overrides });
const animation = (skillId, start, durationMs) => [
  event({ time: start, stateChange: 67, skillId, value: durationMs }),
  event({ time: start + durationMs, stateChange: 68, skillId, value: durationMs, activation: 3 })
];
const fixture = (events, elite = 63) =>
  log({ agents: [{ ...log().agents[0], profession: 9, elite }], events: [...mappings, ...events] });
const found = (events, specializationId = 'renegade') =>
  eiInstantActions(
    evtcReconstructionContext({
      profile: { professionId: 'revenant', specializationId },
      playerAddress: PLAYER,
      catalog: revenantCatalog,
      recordedActions: [],
      log: fixture(events)
    })
  ).map((action) => action.rawSkillId);

test("Band Together visuals become enhanced casts only outside the base skill's own animation", () => {
  assert.deepEqual(found([visual(3000)]), [ID.RAZORCLAWS_RAGE_ID_72363]);
  assert.deepEqual(found([visual(3000, { source: 0x2000n })]), []);
  assert.deepEqual(found([visual(3000)], 'herald'), []);

  // EI IsCasting covers the actual cast window inclusively, widened by the 10 ms server delay on both sides.
  const razorclawCast = animation(ID.RAZORCLAWS_RAGE, 1000, 360);
  for (const [time, enhanced] of [
    [989, true],
    [990, false],
    [1180, false],
    [1370, false],
    [1371, true]
  ]) {
    assert.deepEqual(found([...razorclawCast, visual(time)]), enhanced ? [ID.RAZORCLAWS_RAGE_ID_72363] : []);
  }

  assert.deepEqual(found([...animation(ID.ICERAZORS_IRE, 1000, 360), visual(1180)]), [ID.RAZORCLAWS_RAGE_ID_72363]);
});

test('EVTC import replays an enhanced summon as its base skill without duplicating an animated cast', () => {
  const imported = reconstructEvtcRotation(
    fixture([
      event({ time: 900, stateChange: 1 }),
      ...animation(ID.ICERAZORS_IRE, 1000, 520),
      visual(1360, { skillId: ICERAZOR_EFFECT }),
      visual(2000),
      event({ time: 4000, stateChange: 2 })
    ]),
    revenantCatalog
  );
  const warband = [ID.ICERAZORS_IRE, ID.RAZORCLAWS_RAGE];
  assert.deepEqual(
    imported.rotation.filter((command) => warband.includes(command.skillId)).map((command) => command.skillId),
    warband
  );
});
