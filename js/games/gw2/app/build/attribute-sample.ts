/** Prepare a detached player sample so gear requirements and the attribute panel use the same profession rules. */
import { createGw2CombatQuery } from '#gw2/platform/combat-calculation/combat-query.js';
import { createLiveEffects } from '#gw2/platform/combat/live-effects.js';
import { ACTOR } from '#gw2/platform/constants.js';
import { createAristocracyPreviewQueries } from '#gw2/platform/equipment/relics/runtime.js';
import type { SimulationEvent } from '#gw2/platform/events/events.js';
import { resolveProfessionContract } from '#gw2/platform/profession-definition/compile-contract.js';
import type { Gw2ProfessionSource } from '#gw2/platform/profession-definition/family-contract.js';
import type {
  PreviewControl,
  ProfessionAttributePreviewInput,
  ProfessionAttributePreviewPreparation
} from '#gw2/platform/profession-presentation/attribute-preview.js';
import type { Gw2Config } from '#gw2/platform/simulation/config.js';
import type { SkillId } from '#gw2/platform/skills/types.js';

export function samplePlayerAttributes(
  family: Gw2ProfessionSource,
  config: Gw2Config,
  preview?: { readonly context: ProfessionAttributePreviewInput; readonly controls: readonly PreviewControl[] }
) {
  const targetConditions: Record<string, number> = {};
  const queryConfig = preview ? { ...config, target: { ...config.target, conditions: targetConditions } } : config;
  const profession = resolveProfessionContract(family, queryConfig);
  const professionState = profession.createState(queryConfig);
  const events: SimulationEvent[] = [];
  const addBuff = (kind: string, stacks: number, name: string): void => {
    if (!stacks) return;

    // Author one detached grant; its application is derived after profession preparation finishes.
    events.push({
      type: 'buff',
      kind,
      source: name,
      sourceId: 'stat-preview',
      actorType: ACTOR.PLAYER,
      at: 0,
      duration: 60,
      stacks,
      resolvedAudience: {
        includesSelf: true,
        includesSummons: false,
        alliedPlayerCount: 0,
        companionIds: [],
        recipientCount: 1
      }
    });
  };

  // A one-second sample avoids treating default zero-valued expiry timers as newly expired buffs.
  const time = 1;
  const queryOptions: ProfessionAttributePreviewPreparation['queryOptions'] = { conditionDurations: false };
  const previewCooldowns = new Set<SkillId>();
  const sample = { config: queryConfig, professionState, addBuff };
  family.ui.prepareAttributeSample(sample);

  if (preview) {
    for (const control of preview.controls) {
      const value = preview.context.values[control.key];
      const count = Number(value) || 0;
      const field = control.field || control.key;

      if (control.kind === 'buff') addBuff(field, count, control.label);

      if (control.kind === 'condition') targetConditions[field] = count;

      // Share anonymous condition-count inputs with damage previews while keeping named conditions independent.
      if (control.kind === 'conditionCount')
        for (let index = 0; index < count; index++) targetConditions[`preview-condition-${index}`] = 1;
    }

    family.ui.prepareAttributePreview({
      ...preview.context,
      ...sample,
      time,
      events,
      setSkillOnCooldown: (skillId) => {
        previewCooldowns.add(skillId);
      },
      targetConditions,
      queryOptions
    });
  }

  const liveEffects = createLiveEffects(queryConfig);
  // Preview assumptions replace earlier grants; only the final prepared packet of each kind enters the controller.
  const grants = new Map<string, SimulationEvent>();
  for (const event of events) if (event.type === 'buff') grants.set((event.kind || '').toLowerCase(), event);
  for (const event of grants.values()) liveEffects.grant(event);

  const event: SimulationEvent = {
    type: 'action',
    at: time,
    actorType: ACTOR.PLAYER,
    source: 'Player',
    sourceId: 'stat-preview',
    skillWeapon: queryOptions.skillWeapon
  };
  const query = createGw2CombatQuery({
    profession,
    config: queryConfig,
    events,
    // Owner-selected recharge states suppress passives without executing a cast or altering the saved build.
    skillOnCooldown: (skillId) => previewCooldowns.has(skillId),
    attributePreviewPlayerHealthFraction: preview ? Number(preview.context.values.playerHealth ?? 100) / 100 : undefined
  });
  // Seed an isolated active stack window so both displayed and conjure durations use the relic's combat formula.
  const aristocracyStacks = Number(preview?.context.values.aristocracy ?? 0);
  const relic = aristocracyStacks ? createAristocracyPreviewQueries(aristocracyStacks) : undefined;

  const runtime = {
    profession: professionState,
    output: preview ? undefined : ('score' as const),
    activeWeaponSet: queryConfig.startingWeaponSet,
    liveEffects,
    engagement: { startTime: 0 },
    relic
  };
  const stats = query.statsAt(time, event, runtime);
  const critical = query.critical(event, time, runtime, stats);
  return { stats, critical, query, event, runtime, time, queryOptions };
}
