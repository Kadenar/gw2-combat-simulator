/** Executes explicit preparation and shared buffs through accepted effect storage. */
import { ownerAttributeEffects } from '@kadenar/gw2-build-calculator/attributes';
import type { Gw2AttributeContributions } from '@kadenar/gw2-build-calculator/attributes';

import type { RotationEffectCommand } from '#gw2/platform/builds/rotation.js';
import { gw2Time } from '#gw2/platform/combat/clock.js';
import type { BuffStatePolicy } from '#gw2/platform/combat/effect-state.js';
import type { PlayerBuffQueries } from '#gw2/platform/combat/live-effects.js';
import { ACTOR, COMBO_FIELD, RECIPIENT } from '#gw2/platform/constants.js';
import {
  FOOD_BUFFS,
  foodBuffKind,
  PRECAST_EFFECTS,
  ROTATION_BUFFS,
  rotationBuffEquipped,
  SHARED_FGS_KIND
} from '#gw2/platform/equipment/rotation-effects.js';
import { sigilOfFrenzyRecharging, triggerSigilOfFrenzy } from '#gw2/platform/equipment/sigils/frenzy.js';
import { gw2SigilSet } from '#gw2/platform/equipment/sigils/loadout.js';
import type { AvailabilityResult } from '#gw2/platform/execution/availability.js';
import type { Gw2Runtime } from '#gw2/platform/simulation/runtime-state.js';
import { FIERY_GREATSWORD_ATTRIBUTES } from '#gw2/platform/skills/fiery-greatsword.js';
import { SHARED_SKILL_IDS } from '#gw2/platform/skills/shared-actions.js';
import type { Skill } from '#gw2/platform/skills/types.js';

export const ROTATION_BUFF_POLICIES: readonly BuffStatePolicy[] = [
  { kind: SHARED_FGS_KIND, name: 'Shared Fiery Greatsword', maximumStacks: 1 },
  ...Object.entries(FOOD_BUFFS).map(([id, effect]) => ({ kind: foodBuffKind(id), name: effect.name, maximumStacks: 1 }))
];

export function rotationEffectName(command: RotationEffectCommand): string {
  return command.type === 'precast' ? PRECAST_EFFECTS[command.relic].name : ROTATION_BUFFS[command.buff].name;
}

/** Sigil entries need their sigil on the active set and a ready internal cooldown; other grants are never refused. */
export function rotationEffectRejection(
  runtime: Pick<Gw2Runtime, 'config' | 'activeWeaponSet' | 'mechanics' | 'time'>,
  command: RotationEffectCommand
): string | null {
  if (command.type !== 'buff') return null;

  const name = ROTATION_BUFFS[command.buff].name;

  if (!rotationBuffEquipped(command.buff, gw2SigilSet(runtime.config, runtime.activeWeaponSet).names ?? []))
    return `${name} is not equipped on the active weapon set.`;

  if (command.buff === 'sigil-of-frenzy' && sigilOfFrenzyRecharging(runtime)) return `${name} is recharging.`;

  return null;
}

/** Live execution capabilities that some grants need beyond the runtime itself. */
export interface RotationGrantContext {
  /** Player finishers bind only to fields with their own combo owner, so the ally field takes that owner. */
  readonly comboOwnerId: string;
  readonly skillOnBar: (skill: Skill) => boolean;
}

/**
 * Only the explicit relic command is gated by combat entry. Shared bundles, food grants, ally fields, and kill procs can
 * occur at any cursor.
 */
export function grantRotationEffect(
  runtime: Gw2Runtime,
  command: RotationEffectCommand,
  { comboOwnerId, skillOnBar }: RotationGrantContext
): void {
  const event = {
    type: 'marker' as const,
    at: runtime.time,
    source: 'Preparation',
    sourceId: 'rotation-effect',
    actorType: ACTOR.PLAYER,
    skillName: rotationEffectName(command)
  };

  if (command.type === 'precast') {
    runtime.relic.prepare(runtime, command, event);
    return;
  }

  if (command.buff === 'sigil-of-frenzy') {
    triggerSigilOfFrenzy(runtime, skillOnBar);
    return;
  }

  const definition = ROTATION_BUFFS[command.buff];
  const duration = command.durationMs == null ? definition.duration : command.durationMs / 1000;

  // The ally owns no player modifiers. Ambient priority lets a finisher's own authoritative field win.
  if (command.buff === 'ally-fire-field') {
    runtime.effects.emit({
      kind: 'packet',
      cause: event,
      event: {
        type: 'combo_field',
        at: event.at,
        source: 'Preparation',
        sourceId: command.buff,
        actorType: ACTOR.ENVIRONMENT,
        skillName: definition.name,
        fieldId: `${comboOwnerId}:rotation-buff:${command.buff}:${event.at}`,
        fieldType: COMBO_FIELD.FIRE,
        expiresAt: gw2Time(event.at + duration),
        ownerId: comboOwnerId,
        ownerActorType: ACTOR.ENVIRONMENT
      }
    });
    return;
  }

  const kind = command.buff === 'fiery-greatsword' ? SHARED_FGS_KIND : foodBuffKind(command.buff);
  runtime.effects.emit({
    kind: 'packet',
    cause: event,
    event: {
      type: 'buff',
      at: event.at,
      kind,
      name: definition.name,
      skillName: definition.name,
      source: 'Preparation',
      sourceId: command.buff,
      actorType: ACTOR.PLAYER,
      stacks: 1,
      duration,
      audience: { recipients: RECIPIENT.SELF }
    }
  });

  if (command.buff === 'fiery-greatsword') runtime.autoattackController.reset();
}

/** All consumers query accepted windows, including expiry and explicit bundle removal at the same timestamp. */
export function sharedFieryGreatsword(queries: Pick<PlayerBuffQueries, 'stacks'> | undefined, at: number): boolean {
  return (queries?.stacks(SHARED_FGS_KIND, at, 1) ?? 0) > 0;
}

// Temporary grants share native conjure conversion eligibility and resolve before fixed actor projections.
const ROTATION_ATTRIBUTE_GRANTS = [
  ...Object.entries(FOOD_BUFFS).map(([id, food]) => ({
    kind: foodBuffKind(id),
    contribution: { attributeEffects: ownerAttributeEffects({ attributeBonuses: food.stats }) }
  })),
  {
    kind: SHARED_FGS_KIND,
    contribution: { attributeEffects: ownerAttributeEffects({ attributeBonuses: FIERY_GREATSWORD_ATTRIBUTES }) }
  }
];

/** Distinct food procs add independently; repeated grants of one food never multiply its bonus. */
export function rotationBuffContributions(
  queries: Pick<PlayerBuffQueries, 'stacks'> | undefined,
  at: number
): readonly Gw2AttributeContributions[] {
  const contributions: Gw2AttributeContributions[] = [];

  if (queries)
    for (const grant of ROTATION_ATTRIBUTE_GRANTS)
      if (queries.stacks(grant.kind, at, 1) > 0) contributions.push(grant.contribution);

  return contributions;
}

/** Shared bundle gates override native weapon bars while leaving utility and profession skills to their owners. */
export function sharedBundleAvailability(
  runtime: Pick<Gw2Runtime, 'liveEffects' | 'time'>,
  skill: Skill
): AvailabilityResult | undefined {
  const held = sharedFieryGreatsword(runtime.liveEffects.queries, runtime.time);
  const bundleSkill = skill.skillWeapon === 'Fiery Greatsword';

  if (held && (bundleSkill || skill.id === SHARED_SKILL_IDS.SWAP_WEAPONS)) return { ready: true };

  if (held && skill.type === 'Weapon')
    return {
      ready: false,
      retryAt: null,
      code: 'bundle',
      reason: 'Drop Fiery Greatsword to use equipped weapon skills.'
    };

  // Native conjure declarations retain their own availability gate.
  if (!held && bundleSkill && !('conjureSourceId' in skill))
    return { ready: false, retryAt: null, code: 'bundle', reason: 'Pick up a shared Fiery Greatsword first.' };

  return undefined;
}

/** Swapping out consumes the shared bundle without leaving a ground pickup or changing weapon sets. */
export function dropSharedFieryGreatsword(runtime: Gw2Runtime): void {
  runtime.mechanics.combat.endBuffs(SHARED_FGS_KIND, runtime.time, () => true);
  runtime.autoattackController.reset();
  runtime.effects.emit({
    kind: 'packet',
    event: {
      type: 'sigil_swap',
      at: runtime.time,
      source: 'Shared Fiery Greatsword',
      sourceId: 'fiery-greatsword',
      actorType: ACTOR.PLAYER
    }
  });
}
