/** Recover a Guardian's clipped pistol charge from its opening hit. Willbender can also retain a Resolve precast. */
import type {
  EvtcProfessionReconstructionContext,
  EvtcRecordedRotationAction
} from '#gw2/integrations/logs/evtc/rotation/professions/types.js';
import { EVTC_STATE_CHANGE } from '#gw2/integrations/logs/evtc/types.js';
import { catalogSkillById } from '#gw2/integrations/logs/shared/rotation/catalog.js';
import { referenceCastTimeMs, strikePacketOffsets } from '#gw2/integrations/logs/shared/rotation/timing.js';
import { quantizeGw2ActionTimingMs } from '#gw2/platform/combat/action-tick.js';
import { skillActionEffects } from '#gw2/platform/effects/actions.js';
import { GUARDIAN_SKILL_IDS as ID } from '#gw2/professions/guardian/data/ids.js';

const JURISDICTION_RELEASE = 71818;
const FLOWING_RESOLVE_BUFF = 62632;

export function restoreGuardianPistolOpener(
  context: EvtcProfessionReconstructionContext,
  actions: readonly EvtcRecordedRotationAction[],
  combatStart: number
): readonly EvtcRecordedRotationAction[] {
  // A buff finder can report the initial Resolve snapshot as a fresh cast. Date that snapshot from its remaining duration below.
  const [release, ...later] = actions.filter(
    (a) =>
      !(
        a.rawSkillId === ID.FLOWING_RESOLVE &&
        a.evidence === 'effect' &&
        context.log.events[a.eventIndex]?.stateChange === EVTC_STATE_CHANGE.BUFF_INITIAL &&
        context.log.events[a.eventIndex]?.time <= combatStart
      )
  );

  if (release?.rawSkillId !== JURISDICTION_RELEASE || release.start > combatStart || release.end < combatStart)
    return actions;

  const charge = catalogSkillById(context.catalog, ID.JURISDICTION);
  const strike = charge?.effects?.find((effect) => effect.type === 'strike');

  if (!charge || !strike) return actions;

  const opensCombat = context.log.events.some(
    (e) =>
      e.time === combatStart &&
      e.source === context.playerAddress &&
      e.target !== context.playerAddress &&
      e.skillId === JURISDICTION_RELEASE &&
      e.stateChange === EVTC_STATE_CHANGE.NONE &&
      !e.buff &&
      e.value > 0
  );

  if (!opensCombat) return actions;

  const start = combatStart - strikePacketOffsets(charge, strike)[0];
  const chargeMs = referenceCastTimeMs(charge);
  const opener: EvtcRecordedRotationAction = {
    ...release,
    canonicalSkillId: ID.JURISDICTION,
    canonicalName: charge.name,
    start,
    end: release.end,
    evidence: 'synthesized',
    status: 'completed',
    expectedDurationMs: chargeMs,
    metadataAccurate: false
  };
  const restored = [opener, ...later];

  if (context.profile.specializationId !== 'willbender') return restored;

  const snapshot = context.log.events.find(
    (e) =>
      e.stateChange === EVTC_STATE_CHANGE.BUFF_INITIAL &&
      e.skillId === FLOWING_RESOLVE_BUFF &&
      e.target === context.playerAddress &&
      e.source === context.playerAddress &&
      e.time >= release.start &&
      e.time <= release.end &&
      e.value > 0
  );
  const resolve = catalogSkillById(context.catalog, ID.FLOWING_RESOLVE);

  if (!snapshot || !resolve) return restored;

  const window = skillActionEffects(resolve).find((e) => e.type === 'buff' && e.kind === 'resolve');

  if (window?.type !== 'buff' || typeof window.duration !== 'number' || snapshot.value > window.duration * 1000)
    return restored;

  // Resolve grants its buff on completion. Round the measured gap to the replay clock before placing its cast.
  const measuredEnd = snapshot.time + snapshot.value - window.duration * 1000;

  if (quantizeGw2ActionTimingMs(measuredEnd - start) > 0) return restored;

  const end = start - quantizeGw2ActionTimingMs(start - measuredEnd);
  const duration = referenceCastTimeMs(resolve);
  return [
    {
      rawSkillId: ID.FLOWING_RESOLVE,
      rawName: resolve.name,
      start: end - duration,
      end,
      eventIndex: context.log.events.indexOf(snapshot),
      evidence: 'synthesized',
      status: 'completed',
      expectedDurationMs: duration,
      metadataAccurate: false
    },
    ...restored
  ];
}
