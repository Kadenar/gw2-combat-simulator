import { gw2Time } from '#gw2/platform/combat/clock.js';
import { isGw2PlayerActorEvent } from '#gw2/platform/combat/state/event-ownership.js';
import { ACTOR, BOON, COMBO_FIELD, COMBO_FINISHER, CONDITION, CONTROL, RECIPIENT } from '#gw2/platform/constants.js';
import { requireSkillAction } from '#gw2/platform/effects/actions.js';
import { impactEffects } from '#gw2/platform/effects/authoring.js';
import { buildResolverCondition } from '#gw2/platform/effects/packet-builders.js';
import { SIGIL_IDS } from '#gw2/platform/equipment/sigils/data.js';
import type { MechanicQueriesOf } from '#gw2/platform/profession-definition/mechanic-context.js';
import type { RuntimeHooks } from '#gw2/platform/profession-definition/runtime-hooks.js';
import { professionCoreState } from '#gw2/platform/profession-definition/state.js';
import { effectNumber, requireEffect, requireSkill, skillNumber } from '#gw2/platform/skills/balance-profiles.js';
import type { Skill, SkillDefinition } from '#gw2/platform/skills/types.js';
import { GUARDIAN_SKILL_IDS as ID } from '#gw2/professions/guardian/data/ids.js';
import type {
  GuardianResolverContext,
  GuardianResolverEvent,
  GuardianRuntime,
  GuardianRuntimeState,
  GuardianSkill
} from '#gw2/professions/guardian/types.js';

/** Canonical Core guardian skill definitions grouped by their GW2 owner. */

const IGNITION_PLACEMENT_MS = 280;

export const GUARDIAN_WEAPONS_PISTOL_SKILL_MECHANICS: Readonly<Record<number, SkillDefinition>> = {
  [ID.THROUGH_THE_HEART]: {
    name: 'Through the Heart',
    icon: 'https://render.guildwars2.com/file/CDCD4A9B6BC15D930A2E3B956D74A86671E4F835/3256351.png',
    type: 'Weapon',
    weapon: 'Pistol',
    slot: 'Weapon_1',
    cooldown: 0,
    autoattack: true,
    // Ordinary repeatable attack; excluded from player-input metrics.
    castTimeMs: 600,
    interruptCommitMs: 360,
    // Early committed cuts recover at 560 ms. Cutting at 520 ms releases the next cast immediately.
    retainsCastLockoutAfterInterrupt: true,
    interruptLockoutUntilMs: 560,
    interruptLockoutReleaseMs: 520,
    // Keep the projectile strike and Bleeding on one committed impact.
    effects: impactEffects(
      { atMs: 360, timingAnchor: 'castStart', timingScale: 'fixed', persistsAfterInterrupt: true },
      [
        {
          type: 'strike',
          coefficient: 0.6,
          projectile: true
        },
        {
          type: 'condition',
          condition: CONDITION.BLEEDING,
          stacks: 1,
          duration: 8,
          projectile: true
        }
      ]
    )
  },
  [ID.PEACEKEEPER]: {
    name: 'Peacekeeper',
    icon: 'https://render.guildwars2.com/file/E0F376A8512ECB5938A6C7B10477F6C397FF0D00/3256352.png',
    type: 'Weapon',
    weapon: 'Pistol',
    slot: 'Weapon_2',
    cooldown: 6,
    // EVTC impact offsets keep Burning aligned with each strike.
    castTimeMs: 1040,
    interruptCommitMs: 960,
    // Share timing defaults while preserving each packet, effect order, and local schedule.
    effects: impactEffects({ timingAnchor: 'castStart', timingScale: 'fixed', persistsAfterInterrupt: true }, [
      {
        type: 'strike',
        ticks: [280, 480, 640, 800, 960].map((atMs) => ({
          atMs,
          coefficient: 0.25
        }))
      },
      // Each strike applies the same Burning packet at its impact time.
      ...[280, 480, 640, 800, 960].map((atMs) => ({
        type: 'condition' as const,
        ticks: [{ atMs, condition: CONDITION.BURNING, stacks: 1, duration: 1.5 }]
      }))
    ])
  },
  [ID.SYMBOL_OF_IGNITION]: {
    name: 'Symbol of Ignition',
    icon: 'https://render.guildwars2.com/file/93750C95B5645112B9ED807DE3AF29A340037ED0/3256353.png',
    type: 'Weapon',
    weapon: 'Pistol',
    slot: 'Weapon_3',

    cooldown: 12,
    internalCooldown: 0.24,
    // Author symbol identity independently of the skill's display text.
    tags: ['symbol'],
    castTimeMs: 360,
    interruptCommitMs: 320,
    comboFields: [
      {
        ownerId: 'guardian',
        fieldType: COMBO_FIELD.LIGHT,
        duration: 4,
        startAnchor: 'castStart',
        startMs: IGNITION_PLACEMENT_MS
      }
    ],
    // Share timing defaults while preserving each packet, effect order, and local schedule.
    effects: impactEffects({ timingAnchor: 'castStart', timingScale: 'fixed', persistsAfterInterrupt: true }, [
      {
        type: 'strike',
        metadata: { guardianSymbol: true },
        coefficient: 0.4,
        // Ignition pulses on its own 680 ms cadence, independently of its four-second field.
        atMs: IGNITION_PLACEMENT_MS,
        applications: 5,
        intervalMs: 680
      },
      {
        type: 'boon',
        boon: BOON.MIGHT,
        stacks: 1,
        duration: 5,
        audience: { recipients: RECIPIENT.PARTY },
        atMs: IGNITION_PLACEMENT_MS,
        applications: 5,
        intervalMs: 680
      }
    ]),
    // A successful cast places the field on its first pulse, before cast recovery ends.
    sideEffects: [
      {
        on: 'castStart',
        when: (_runtime, cast) => !cast.cancelledBeforeCommit,
        do: {
          type: 'guardian.place-ignition',
          id: 'ignition',
          effects: [
            {
              type: 'condition',
              name: 'Burning',
              condition: CONDITION.BURNING,
              stacks: 1,
              duration: 1,
              actorType: ACTOR.PLAYER
            },
            {
              type: 'buff',
              name: 'guardian-symbol-of-ignition-field',
              kind: 'guardian-symbol-of-ignition-field',
              stacks: 1,
              duration: 4,
              actorType: ACTOR.EFFECT
            }
          ]
        }
      }
    ]
  },
  [ID.HAIL_OF_JUSTICE]: {
    name: 'Hail of Justice',
    icon: 'https://render.guildwars2.com/file/1A29DD0527137526CB1D355403DC009A57D767A6/3256354.png',
    type: 'Weapon',
    weapon: 'Pistol',
    slot: 'Weapon_4',
    cooldown: 10,
    ammo: 2,

    ammoCastLockout: 1,
    castTimeMs: 1120,
    // Cancelling the channel keeps landed hits and their conditions, while dropping later packets.
    interruptMode: 'per-packet',
    // Share timing defaults while preserving each packet, effect order, and local schedule.
    effects: impactEffects({ timingAnchor: 'castStart', timingScale: 'fixed' }, [
      {
        type: 'strike',
        ticks: [280, 440, 640, 800, 960].map((atMs) => ({
          atMs,
          coefficient: 0.3,
          projectile: true
        }))
      },
      {
        type: 'condition',
        ticks: [280, 440, 640, 800, 960].map((atMs) => ({
          atMs,
          condition: CONDITION.BLEEDING,
          stacks: 1,
          duration: 8,
          projectile: true
        }))
      },
      {
        type: 'condition',
        ticks: [280, 440, 640, 800, 960].map((atMs) => ({
          atMs,
          condition: CONDITION.CRIPPLED,
          stacks: 1,
          duration: 1,
          projectile: true
        }))
      }
    ])
  },
  [ID.JURISDICTION]: {
    name: 'Jurisdiction',
    icon: 'https://render.guildwars2.com/file/18E2D752067BEAC1E47A2928DFF2A1CE13B8DE3B/3256355.png',
    type: 'Weapon',
    weapon: 'Pistol',
    slot: 'Weapon_5',
    cooldown: 20,
    castTimeMs: 800,
    interruptCommitMs: 640,
    // Keep the projectile's strike, Burning, and stun on one committed impact.
    effects: impactEffects(
      { atMs: 640, timingAnchor: 'castStart', timingScale: 'fixed', persistsAfterInterrupt: true },
      [
        {
          type: 'strike',
          coefficient: 3,
          projectile: true
        },
        {
          type: 'condition',
          condition: CONDITION.BURNING,
          stacks: 5,
          duration: 6
        },
        {
          type: 'control',
          controlKind: CONTROL.STUN
        }
      ]
    )
  }
};

/** Selected field duration is shared by placement and the public combo field. */
export function guardianIgnitionFields(runtime: MechanicQueriesOf<GuardianRuntime>): Skill['comboFields'] {
  const skill = requireSkill(runtime.helpers, ID.SYMBOL_OF_IGNITION);

  // Removing the activation declaration disables its field as well as its placement transition.
  if (!skill.sideEffects?.some(({ do: action }) => 'id' in action && action.id === 'ignition')) return [];

  const field = requireEffect(
    skill,
    'buff',
    'guardian-symbol-of-ignition-field',
    requireSkillAction(skill, 'ignition')
  );
  return field
    ? [
        {
          ownerId: 'guardian',
          fieldType: COMBO_FIELD.LIGHT,
          duration: effectNumber(skill, field, 'duration'),
          startAnchor: 'castStart',
          startMs: IGNITION_PLACEMENT_MS
        }
      ]
    : [];
}

const guardianIgnitionActions: RuntimeHooks<GuardianRuntimeState, GuardianSkill>['sideEffectHandlers'] = {
  'guardian.place-ignition'(runtime, context) {
    if (context.kind !== 'cast') return;

    // Register the selected field at placement so same-tick hits can ignite and the prior field can expire normally.
    const at = gw2Time(context.cast.start + IGNITION_PLACEMENT_MS / 1000);
    runtime.schedule('guardian.open-ignition', at, context.cast.id, undefined, -10);
  }
};

/** Registers pistol ignition actions with the Core hook assembly. */
export const guardianIgnitionLifecycle = {
  sideEffectHandlers: guardianIgnitionActions,
  tasks: {
    'guardian.open-ignition'(runtime, castId) {
      const action = runtime.facts.actionFor(String(castId));
      const field = action?.comboFields?.find((field) => field.fieldType === COMBO_FIELD.LIGHT);

      if (!field) return;

      runtime.profession.core.symbolIgnitionStartsAt = runtime.time;
      runtime.profession.core.symbolIgnitionUntil = gw2Time(runtime.time + Number(field.duration));
    }
  }
} satisfies RuntimeHooks<GuardianRuntimeState, GuardianSkill>;

// A symbol strike can trigger Justice or Sigil of Torment. Their condition applications can spend Ignition's shared cooldown.
export function reactToSymbolOfIgnition(context: GuardianResolverContext, event: GuardianResolverEvent): void {
  const ignitionSkill = requireSkill(context.helpers, ID.SYMBOL_OF_IGNITION);

  if (!ignitionSkill.sideEffects?.some(({ do: action }) => 'id' in action && action.id === 'ignition')) return;

  const burning = requireEffect(
    ignitionSkill,
    'condition',
    CONDITION.BURNING,
    requireSkillAction(ignitionSkill, 'ignition')
  );

  if (!burning) return;

  const burningBolt =
    event.type === 'condition' &&
    event.condition === CONDITION.BURNING &&
    !!event.comboId &&
    event.fieldType === COMBO_FIELD.FIRE &&
    event.finisherType === COMBO_FINISHER.WHIRL;
  const playerBurn =
    event.type === 'condition' &&
    event.condition === CONDITION.BURNING &&
    (event.skillId === ID.ZEALOTS_FLAME || event.skillId === ID.WILLBENDER_JUSTICE || burningBolt);
  const playerHit =
    isGw2PlayerActorEvent(event) && ((event.type === 'damage' && (event.coefficient || 0) > 0) || playerBurn);
  const sigilTorment =
    event.type === 'condition' &&
    event.condition === CONDITION.TORMENT &&
    event.actorType === ACTOR.EFFECT &&
    event.sourceId === `sigil.${SIGIL_IDS.TORMENT}`;

  if (event.skillId === ID.SYMBOL_OF_IGNITION || !(playerHit || sigilTorment)) return;

  // Ignition reads the live Core window through the shared state accessor.
  const state = professionCoreState(context.profession);

  if (
    (state.symbolIgnitionUntil || 0) <= (state.symbolIgnitionStartsAt || 0) ||
    event.at < (state.symbolIgnitionStartsAt || 0) ||
    event.at > (state.symbolIgnitionUntil || 0)
  ) {
    return;
  }

  if (
    !context.procs.claimCooldown(
      'guardian.core.symbolIgnition',
      event.at,
      skillNumber(ignitionSkill, 'internalCooldown')
    )
  )
    return;

  context.effects.emit({
    kind: 'packet',
    event: buildResolverCondition({
      at: event.at,
      priority: 5,
      source: 'guardian',
      sourceId: ID.SYMBOL_OF_IGNITION,
      actorType: ACTOR.PLAYER,
      // Ignition remains attributed to the actual impact that claimed its cooldown.
      activationId: event.activationId,
      causalOrder: event.causalOrder ?? event.eventOrder,
      skillId: ID.SYMBOL_OF_IGNITION,
      skillName: 'Symbol of Ignition',
      name: 'Symbol of Ignition - Ignition',
      condition: String(burning.condition),
      stacks: effectNumber(ignitionSkill, burning, 'stacks'),
      duration: effectNumber(ignitionSkill, burning, 'duration'),
      triggeredBy: event.skillName,
      projectile: event.projectile === true || burningBolt
    })
  });
}
