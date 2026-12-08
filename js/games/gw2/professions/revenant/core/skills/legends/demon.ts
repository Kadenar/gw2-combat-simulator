/** Owns Legendary Demon Stance skill definitions and its Unyielding Impact follow-up. */
import { GW2_TICK_MS, gw2Interval, gw2Time } from '#gw2/platform/combat/clock.js';
import { ACTOR, BOON, COMBO_FIELD, COMBO_FINISHER, CONDITION, CONTROL, RECIPIENT } from '#gw2/platform/constants.js';
import {
  conditionEffectTicks,
  effectFirstAtMs,
  impactEffects,
  strikeEffectCoefficient
} from '#gw2/platform/effects/authoring.js';
import { buildResolverCondition, buildResolverStrike } from '#gw2/platform/effects/packet-builders.js';
import { denySkillCast, type AvailabilityResult } from '#gw2/platform/execution/availability.js';
import type { RuntimeCast } from '#gw2/platform/execution/cast-contracts.js';
import { skillFlipReady } from '#gw2/platform/execution/skill-flips.js';
import type { MechanicQueriesOf } from '#gw2/platform/profession-definition/mechanic-context.js';
import type { Skill, SkillDefinition } from '#gw2/platform/skills/types.js';
import type { RevenantRuntime } from '#gw2/professions/revenant/core/events.js';
import { activeRevenantUpkeep, revenantUpkeepOwner } from '#gw2/professions/revenant/core/mechanics/upkeep.js';
import { REVENANT_SKILL_IDS as ID } from '#gw2/professions/revenant/data/ids.js';
import { UPKEEP_ACTIVATION } from '#gw2/professions/revenant/data/upkeep-skills.js';
import { revenantEnergyCost } from '#gw2/professions/revenant/energy-cost.js';
import type { RevenantSkill } from '#gw2/professions/revenant/types.js';

// Align measured impacts and their attached effects on the nearest 40 ms action tick.
export const REVENANT_DEMON_SKILL_MECHANICS: Readonly<Record<number, SkillDefinition<RevenantSkill>>> = {
  [ID.RESIST_THE_DARKNESS]: {
    name: 'Resist the Darkness',
    icon: 'https://render.guildwars2.com/file/330609F64410624EEE5B24FD7E46CC23F70B7D0E/961440.png',
    type: 'Elite',
    slot: 'Elite',

    cooldown: 0,
    energyCost: 0,
    legendId: 'LegendaryDemon',
    // Custom: Releases the active upkeep skill and exposes its parent again; see `core/mechanics/upkeep.ts`.
    castTimeMs: 0,
    effects: [],
    // The declaration owns this activation; shared mechanics retain its live state.
    sideEffects: [{ on: 'castCommit', do: { type: 'revenant.release-upkeep' } }]
  },
  [ID.PAIN_ABSORPTION]: {
    name: 'Pain Absorption',
    icon: 'https://render.guildwars2.com/file/F055F7F66C3C5B9D99D0DD7AF20745A6350EA9DB/961447.png',
    type: 'Utility',
    slot: 'Utility',

    // Mesmer form changes activation cost independently of upkeep drain.
    mesmerEnergyCost: 10,
    mesmerRecharge: 5,
    cooldown: 0,
    energyCost: 30,
    legendId: 'LegendaryDemon',
    // Grant the base boons without assuming any allied conditions were absorbed.
    castTimeMs: 360,
    effects: [
      {
        type: 'boon',
        boon: BOON.RESISTANCE,
        audience: { recipients: RECIPIENT.PARTY, maximumRecipients: 5 },
        duration: 3,
        stacks: 1
      },
      {
        type: 'boon',
        boon: BOON.RESOLUTION,
        duration: 5,
        stacks: 1
      }
    ]
  },
  [ID.BANISH_ENCHANTMENT]: {
    name: 'Banish Enchantment',
    icon: 'https://render.guildwars2.com/file/D327055AA824ABDDAD70E2606E1C9AF018FF9902/961449.png',
    type: 'Utility',
    slot: 'Utility',

    // Mesmer form changes activation cost independently of upkeep drain.
    mesmerEnergyCost: 5,
    mesmerRecharge: 5,
    cooldown: 0,
    energyCost: 20,
    legendId: 'LegendaryDemon',
    castTimeMs: 440,
    energyPaidAt: 'castCommit',
    // Banish Enchantment commits at 400 ms, preserving the launched multi-hit sequence after interruption.
    interruptCommitMs: 400,
    // Share timing defaults while preserving each packet, effect order, and local schedule.
    effects: impactEffects({ timingAnchor: 'castStart', timingScale: 'fixed', persistsAfterInterrupt: true }, [
      {
        type: 'strike',
        ticks: Array.from({ length: 3 }, (_, index) => ({ atMs: 400 + index * 120, coefficient: 1.2 / 3 })),
        name: 'Banish Enchantment',
        actorType: ACTOR.PLAYER
      },
      {
        type: 'condition',
        ticks: Array.from({ length: 3 }, (_, index) => ({
          atMs: 400 + index * 120,
          condition: CONDITION.CHILLED,
          stacks: 1,
          duration: 1
        })),

        actorType: ACTOR.PLAYER
      },
      {
        type: 'condition',
        ticks: Array.from({ length: 3 }, (_, index) => ({
          atMs: 400 + index * 120,
          condition: CONDITION.TORMENT,
          stacks: 1,
          duration: 3
        })),

        actorType: ACTOR.PLAYER
      }
    ])
  },
  [ID.CALL_TO_ANGUISH]: {
    name: 'Call to Anguish',
    icon: 'https://render.guildwars2.com/file/CA26B3FC712CCF9BD695BD1128B51A759AFA0522/961452.png',
    type: 'Utility',
    slot: 'Utility',
    // Mesmer form changes activation cost independently of upkeep drain.
    mesmerEnergyCost: 10,
    cooldown: 3,
    energyCost: 30,
    legendId: 'LegendaryDemon',
    castTimeMs: 800,
    interruptCommitMs: 760,
    comboFinishers: [{ ownerId: 'revenant', finisherType: COMBO_FINISHER.LEAP }],
    // Share one impact timing while preserving independent payloads and declaration order.
    effects: impactEffects(
      { atMs: 800, timingAnchor: 'castStart', timingScale: 'fixed', persistsAfterInterrupt: true },
      [
        {
          type: 'strike',
          coefficient: 1.2,
          hits: 1,
          name: 'Call to Anguish',
          actorType: ACTOR.PLAYER
        },
        {
          type: 'condition',
          condition: CONDITION.CHILLED,
          stacks: 1,
          duration: 2,
          actorType: ACTOR.PLAYER
        },
        {
          type: 'control',
          actorType: ACTOR.PLAYER,
          controlKind: CONTROL.PULL
        }
      ]
    ),
    // Expose the follow-up on commitment; its declaration owns the window.
    sideEffects: [{ on: 'castCommit', do: { type: 'flipArm', skillId: ID.UNYIELDING_IMPACT, durationSec: null } }]
  },
  [ID.EMPOWERING_MISERY]: {
    name: 'Empowering Misery',
    icon: 'https://render.guildwars2.com/file/0A970C1378D6FEA27195425C05B2E6726E447167/961456.png',
    type: 'Heal',
    slot: 'Heal',

    // Mesmer form changes activation cost independently of upkeep drain.
    mesmerEnergyCost: 1,
    cooldown: 30,
    energyCost: 5,
    legendId: 'LegendaryDemon',
    castTimeMs: 520,
    effects: [
      {
        type: 'boon',
        boon: BOON.MIGHT,
        duration: 8,
        stacks: 1
      }
    ]
  },
  [ID.EMBRACE_THE_DARKNESS]: {
    name: 'Embrace the Darkness',
    icon: 'https://render.guildwars2.com/file/13B6D13EF593CF54DBB204CF6425FDAFC0D723C7/961453.png',
    type: 'Elite',
    slot: 'Elite',

    // Mesmer form changes activation cost independently of upkeep drain.
    mesmerEnergyCost: 1,
    cooldown: 3,
    energyCost: 5,
    upkeepCost: 6,
    pulseInterval: 1,
    legendId: 'LegendaryDemon',
    // The buff and its pulses start on the opening strike. Energy payment and drain start at commit.
    castTimeMs: 440,
    interruptCommitMs: 400,
    comboFields: [{ ownerId: 'revenant', fieldType: COMBO_FIELD.DARK, startAnchor: 'castEnd', duration: 198 }],
    effects: [
      {
        type: 'strike',
        ticks: [{ atMs: 360, coefficient: 0.3 }],
        timingAnchor: 'castStart',
        timingScale: 'fixed',
        name: 'Embrace the Darkness',
        actorType: ACTOR.PLAYER,
        persistsAfterInterrupt: true
      },
      {
        type: 'condition',
        condition: CONDITION.TORMENT,
        stacks: 1,
        duration: 5,
        actorType: ACTOR.PLAYER,
        persistsAfterInterrupt: true
      },
      {
        type: 'condition',
        condition: CONDITION.TORMENT,
        stacks: 2,
        duration: 5,
        actorType: ACTOR.PLAYER,
        persistsAfterInterrupt: true,
        metadata: { trigger: 'empowered-upkeep-pulse' }
      }
    ],
    sideEffects: [
      ...UPKEEP_ACTIVATION,
      {
        on: 'castStart',
        when: (_runtime, cast) => !cast.cancelledBeforeCommit,
        do: { type: 'revenant.embrace-opening' }
      }
    ]
  },
  [ID.INVOKE_TORMENT]: {
    // Invocation emits this payload through its trigger, never a separate cast command.
    rotationInputExcluded: true,
    name: 'Invoke Torment',
    icon: 'https://render.guildwars2.com/file/414A9704F7C62C49DB2604DACDAFABDE7A400499/2261512.png',
    type: 'Action',
    slot: 'Action',
    cooldown: 0,
    energyCost: 0,
    castTimeMs: 0,
    effects: [
      {
        type: 'strike',
        coefficient: 1,
        hits: 1,
        name: 'Invoke Torment',
        actorType: ACTOR.PLAYER
      },
      {
        type: 'condition',
        condition: CONDITION.TORMENT,
        stacks: 1,
        duration: 10,
        actorType: ACTOR.PLAYER
      }
    ]
  },
  [ID.UNYIELDING_IMPACT]: {
    name: 'Unyielding Impact',
    icon: 'https://render.guildwars2.com/file/0BFE7E484552037E102533C3B1590599B00FA4EF/3645915.png',
    type: 'Utility',
    slot: 'Utility',
    // Mesmer form changes activation cost independently of upkeep drain.
    mesmerEnergyCost: 1,
    cooldown: 0,
    energyCost: 5,
    legendId: 'LegendaryDemon',
    // The follow-up commits at 640 ms; later interruption keeps the remaining cast lockout.
    castTimeMs: 920,
    interruptCommitMs: 640,
    retainsCastLockoutAfterInterrupt: true,
    // Share one impact timing while preserving independent payloads and declaration order.
    effects: impactEffects({ atMs: 560, timingAnchor: 'castStart', timingScale: 'fixed' }, [
      {
        type: 'strike',
        coefficient: 1,
        hits: 1,
        name: 'Unyielding Impact',
        actorType: ACTOR.PLAYER
      },
      {
        type: 'condition',
        condition: CONDITION.BURNING,
        stacks: 1,
        duration: 3,
        actorType: ACTOR.PLAYER
      },
      {
        type: 'condition',
        condition: CONDITION.TORMENT,
        stacks: 4,
        duration: 3,
        actorType: ACTOR.PLAYER
      },
      {
        type: 'condition',
        condition: CONDITION.POISONED,
        stacks: 1,
        duration: 3,
        actorType: ACTOR.PLAYER
      }
    ]),
    // A committed follow-up consumes its window and restores the parent.
    sideEffects: [{ on: 'castCommit', do: { type: 'flipConsume', skillId: ID.UNYIELDING_IMPACT } }]
  }
};

/** Demon follow-ups retain their specific denial before generic legend or resource gates. */
export function demonAvailability(
  runtime: MechanicQueriesOf<RevenantRuntime>,
  skill: Skill
): AvailabilityResult | null {
  const flips = runtime.flips;
  const now = runtime.time;

  if (skill.id === ID.UNYIELDING_IMPACT && !skillFlipReady(flips[ID.UNYIELDING_IMPACT], now))
    return denySkillCast(skill, 'revenant.unyielding-impact-inactive', 'cast Call to Anguish first.');

  if (skill.id === ID.CALL_TO_ANGUISH && skillFlipReady(flips[ID.UNYIELDING_IMPACT], now))
    return denySkillCast(skill, 'revenant.unyielding-impact-ready', 'use Unyielding Impact first.');

  return null;
}

// Emit one Embrace the Darkness pulse; an armed empowered pulse selects the stronger Torment packet once.
function embracePulse(runtime: RevenantRuntime, skill: RevenantSkill, at: number, empowered: boolean): void {
  const strike = skill.effects?.find((effect) => effect.type === 'strike');
  const torment = skill.effects?.find(
    (effect) =>
      effect.type === 'condition' && (effect.metadata?.trigger || '') === (empowered ? 'empowered-upkeep-pulse' : '')
  );

  if (strike?.type !== 'strike' || torment?.type !== 'condition')
    throw new Error('Embrace the Darkness is missing its pulse effects.');

  const tick = conditionEffectTicks(torment)[0];
  const common = {
    at,
    source: 'revenant',
    sourceId: skill.id,
    actorType: ACTOR.PLAYER,
    skillId: skill.id,
    skillName: skill.name
  };
  runtime.effects.emit({
    kind: 'packet',
    event: buildResolverStrike({
      ...common,
      name: skill.name,
      coefficient: strikeEffectCoefficient(strike),
      skillWeapon: 'Unequipped'
    })
  });
  runtime.effects.emit({
    kind: 'packet',
    event: buildResolverCondition({
      ...common,
      // Label empowered applications in chart attribution while keeping the shared skill identity.
      name: empowered ? `${skill.name} - Empowered Torment` : `${skill.name} - Torment`,
      ...(torment.metadata ? { metadata: torment.metadata } : {}),
      condition: CONDITION.TORMENT,
      stacks: tick?.stacks || 0,
      duration: tick?.duration || 0
    })
  });
}

function scheduleEmbracePulse(runtime: RevenantRuntime, at: number, upkeepStartsAt: number): void {
  runtime.schedule(
    'revenant.embrace-pulse',
    gw2Time(at),
    upkeepStartsAt,
    revenantUpkeepOwner(ID.EMBRACE_THE_DARKNESS, upkeepStartsAt)
  );
}

/** The opening strike is independent of the periodic clock, even when both hits land on the same tick. */
export function startRevenantEmbrace(runtime: RevenantRuntime, cast: RuntimeCast<RevenantSkill>): void {
  const skill = cast.skill;

  if (activeRevenantUpkeep(runtime, skill.id)) return;

  const strike = skill.effects?.find((effect) => effect.type === 'strike');

  if (!strike) throw new Error('Embrace the Darkness is missing its strike effect.');

  const openingAt = gw2Time(cast.start + (effectFirstAtMs(strike) || 0) / 1000);
  embracePulse(runtime, skill, openingAt, false);

  // Simulations use whole seconds by default. Seeded trials sample the unknown phase once per fight.
  const periodMs = Math.round(gw2Interval(skill.pulseInterval ?? 1) * 1000);
  const phaseMs = (runtime.profession.core.embracePulsePhaseMs ??=
    runtime.random.mode === 'stochastic'
      ? Math.floor(runtime.random.next('revenant.embrace-phase') * (periodMs / GW2_TICK_MS)) * GW2_TICK_MS
      : 0);
  const periods = Math.ceil((Math.round(openingAt * 1000) - phaseMs) / periodMs);
  scheduleEmbracePulse(runtime, (phaseMs + periods * periodMs) / 1000, cast.effectiveEnd);
}

/** A pulse before payment is unempowered. Later pulses consume the live grant and stop when upkeep ends. */
export function resolveEmbracePulse(runtime: RevenantRuntime, upkeepStartsAt: number): void {
  const active = activeRevenantUpkeep(runtime, ID.EMBRACE_THE_DARKNESS, upkeepStartsAt);

  if (runtime.time >= upkeepStartsAt && !active) return;

  const skill = runtime.helpers.skillsById.get(ID.EMBRACE_THE_DARKNESS)!;
  embracePulse(runtime, skill, runtime.time, active?.empoweredNextPulse ?? false);

  if (active) active.empoweredNextPulse = false;

  scheduleEmbracePulse(runtime, runtime.time + gw2Interval(skill.pulseInterval ?? 1), upkeepStartsAt);
}

/** A committed paid skill, including Embrace's own activation, arms Embrace's next pulse. */
export function empowerRevenantEmbrace(runtime: RevenantRuntime, cast: RuntimeCast<RevenantSkill>): void {
  const skill = cast.skill;

  if (skill.id === ID.RESIST_THE_DARKNESS) return;

  // Activation already enabled Embrace, so its cost query now describes a free toggle.
  if (skill.id !== ID.EMBRACE_THE_DARKNESS && !(revenantEnergyCost(runtime, skill) > 0)) return;

  const embrace = activeRevenantUpkeep(runtime, ID.EMBRACE_THE_DARKNESS);

  if (embrace) embrace.empoweredNextPulse = true;
}
