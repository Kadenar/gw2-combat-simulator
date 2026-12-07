// Private deadlines use the same 40 ms clock as scheduled events.
import { gw2Time } from '#gw2/platform/combat/clock.js';
/** Canonical Core revenant skill definitions grouped by their GW2 owner. */
import { isGw2PlayerModifierOwnedEvent } from '#gw2/platform/combat/state/event-ownership.js';
import { ACTOR, COMBO_FIELD, COMBO_FINISHER, CONDITION, CONTROL, WEAPON } from '#gw2/platform/constants.js';
import {
  conditionEffectTicks,
  effectFirstAtMs,
  impactEffects,
  strikeEffectCoefficient
} from '#gw2/platform/effects/authoring.js';
import { buildResolverCondition, buildResolverStrike } from '#gw2/platform/effects/packet-builders.js';
import { gw2ConfiguredWeaponSet } from '#gw2/platform/equipment/weapons/loadout.js';
import type { Gw2ResolverEvent } from '#gw2/platform/events/resolver-event.js';
import type { RuntimeCast } from '#gw2/platform/execution/cast-contracts.js';
import type { RuntimeHooks } from '#gw2/platform/profession-definition/runtime-hooks.js';
import { SHARED_SKILL_IDS } from '#gw2/platform/skills/shared-actions.js';
import type { SkillDefinition } from '#gw2/platform/skills/types.js';
import type { RevenantRuntime } from '#gw2/professions/revenant/core/events.js';
import { REVENANT_SKILL_IDS as ID } from '#gw2/professions/revenant/data/ids.js';
import type { RevenantRuntimeState, RevenantSkill } from '#gw2/professions/revenant/types.js';
import { grantTimedStacks, purgeExpiredStacks } from '#kernel/resources/timed-stacks.js';

// Align measured impacts and their attached effects on the nearest 40 ms action tick.
export const REVENANT_WEAPONS_SPEAR_SKILL_MECHANICS: Readonly<Record<number, SkillDefinition<RevenantSkill>>> = {
  [ID.ABYSSAL_STRIKE]: {
    name: 'Abyssal Strike',
    icon: 'https://render.guildwars2.com/file/FFEE2544DCA106D90E704F6B4E4C3DE2BBA3C9ED/3379183.png',
    type: 'Weapon',
    weapon: 'Spear',
    slot: 'Weapon_1',
    autoattack: true,
    // Ordinary repeatable attack; excluded from player-input metrics.
    cooldown: 0,
    energyCost: 0,
    rechargeReduction: 1,
    // The spear lifecycle reduces Abyssal Raze recharge after the qualifying hit.
    castTimeMs: 520,
    interruptCommitMs: 400,
    // After the hit commits, an interrupt before 480 ms keeps the cast lane occupied until 520 ms.
    retainsCastLockoutAfterInterrupt: true,
    interruptLockoutReleaseMs: 480,
    // Share one impact timing while preserving independent payloads and declaration order.
    effects: impactEffects(
      { atMs: 400, timingAnchor: 'castStart', timingScale: 'fixed', persistsAfterInterrupt: true },
      [
        {
          type: 'strike',
          // The accepted authored strike owns the recharge reward.
          reactions: [
            { on: 'damage.resolved', actor: ACTOR.PLAYER, packets: 'first', do: [{ type: 'revenant.spear-recharge' }] }
          ],
          coefficient: 0.85,
          hits: 1,
          name: 'Abyssal Strike',
          actorType: ACTOR.PLAYER
        },
        {
          type: 'condition',
          condition: CONDITION.TORMENT,
          stacks: 1,
          duration: 3,
          actorType: ACTOR.PLAYER
        },
        {
          type: 'condition',
          condition: CONDITION.VULNERABILITY,
          stacks: 1,
          duration: 6,
          actorType: ACTOR.PLAYER
        }
      ]
    )
  },
  [ID.ABYSSAL_FORCE]: {
    name: 'Abyssal Force',
    icon: 'https://render.guildwars2.com/file/0A9AFFBB077A5DC031C9E4A712C4573E97FED0EC/3379184.png',
    type: 'Weapon',
    weapon: 'Spear',
    slot: 'Weapon_2',
    cooldown: 6,
    energyCost: 4,
    rechargeReduction: 5,
    // The spear lifecycle reduces Abyssal Raze recharge after the qualifying hit.
    castTimeMs: 520,
    interruptCommitMs: 480,
    energyPaidAt: 'castCommit',
    // Share one impact timing while preserving independent payloads and declaration order.
    effects: impactEffects(
      { atMs: 1160, timingAnchor: 'castStart', timingScale: 'fixed', persistsAfterInterrupt: true },
      [
        {
          type: 'strike',
          // The accepted authored strike owns the recharge reward.
          reactions: [
            { on: 'damage.resolved', actor: ACTOR.PLAYER, packets: 'first', do: [{ type: 'revenant.spear-recharge' }] }
          ],
          coefficient: 0.8,
          hits: 1,
          name: 'Abyssal Force',
          actorType: ACTOR.PLAYER
        },
        {
          type: 'condition',
          condition: CONDITION.BURNING,
          stacks: 1,
          duration: 8,
          actorType: ACTOR.PLAYER
        },
        {
          type: 'condition',
          condition: CONDITION.CHILLED,
          stacks: 1,
          duration: 2,
          actorType: ACTOR.PLAYER
        }
      ]
    )
  },
  [ID.ABYSSAL_BLITZ]: {
    name: 'Abyssal Blitz',
    icon: 'https://render.guildwars2.com/file/E4E54213769DC10572D31BDD4573E0B6B9A56DA6/3379185.png',
    type: 'Weapon',
    weapon: 'Spear',
    slot: 'Weapon_3',
    cooldown: 10,
    energyCost: 10,
    rechargeReduction: 3,
    // The spear lifecycle reduces Abyssal Raze recharge after the qualifying hit.
    castTimeMs: 520,
    // Mines survive cancellation once the dash commits, allowing their later hits to recharge Raze.
    interruptCommitMs: 480,
    effects: impactEffects({ timingAnchor: 'castStart', timingScale: 'fixed', persistsAfterInterrupt: true }, [
      {
        type: 'strike',
        // The accepted authored strike owns the recharge reward.
        reactions: [
          { on: 'damage.resolved', actor: ACTOR.PLAYER, packets: 'first', do: [{ type: 'revenant.spear-recharge' }] }
        ],
        name: 'Abyssal Blitz - Mine',
        actorType: ACTOR.PLAYER,
        ticks: [560, 720, 960].map((atMs) => ({ atMs, coefficient: 0.5 }))
      },
      {
        type: 'condition',
        actorType: ACTOR.PLAYER,
        ticks: [560, 720, 960].map((atMs) => ({ atMs, condition: CONDITION.SLOW, stacks: 1, duration: 3 }))
      },
      {
        type: 'condition',
        actorType: ACTOR.PLAYER,
        ticks: [560, 720, 960].map((atMs) => ({ atMs, condition: CONDITION.CHILLED, stacks: 1, duration: 3 }))
      },
      {
        type: 'condition',
        actorType: ACTOR.PLAYER,
        ticks: [560, 720, 960].map((atMs) => ({ atMs, condition: CONDITION.WEAKNESS, stacks: 1, duration: 3 }))
      }
    ])
  },
  [ID.BLITZ_MINES]: {
    name: 'Blitz Mines',
    icon: 'https://render.guildwars2.com/file/E4E54213769DC10572D31BDD4573E0B6B9A56DA6/3379185.png',
    type: 'Weapon',
    weapon: 'Spear',
    // Abyssal Blitz delivers the mine strikes from the original spear cast.
    rotationInputExcluded: true,
    slot: 'Weapon_3',
    cooldown: 0,
    energyCost: 0,
    castTimeMs: 0,
    effects: [
      {
        type: 'strike',
        coefficient: 0.5,
        hits: 1,
        name: 'Blitz Mines',
        actorType: ACTOR.PLAYER
      },
      {
        type: 'condition',
        condition: CONDITION.SLOW,
        stacks: 1,
        duration: 3,
        actorType: ACTOR.PLAYER
      },
      {
        type: 'condition',
        condition: CONDITION.WEAKNESS,
        stacks: 1,
        duration: 3,
        actorType: ACTOR.PLAYER
      }
    ]
  },
  [ID.ABYSSAL_BLOT]: {
    name: 'Abyssal Blot',
    icon: 'https://render.guildwars2.com/file/08C3096215DC0FCE3FCD46FB10E3639178C15C4E/3379186.png',
    type: 'Weapon',
    weapon: 'Spear',
    slot: 'Weapon_4',
    cooldown: 15,
    energyCost: 12,
    // The initial pull recharges Raze by 3 seconds per target, matching the in-game tooltip.
    rechargeReduction: 3,
    castTimeMs: 800,
    energyPaidAt: 'castCommit',
    interruptCommitMs: 720,
    // The dark field spans Blot's five impacts so subsequent spear finishers
    // resolve their combo outcome against the field instead of its damage.
    comboFields: [
      {
        ownerId: 'revenant',
        fieldType: COMBO_FIELD.DARK,
        duration: 1.12,
        startMs: 960,
        startAnchor: 'castStart',
        inclusiveExpiry: true
      }
    ],
    effects: [
      {
        type: 'strike',
        // The accepted authored strike owns the recharge reward.
        reactions: [
          { on: 'damage.resolved', actor: ACTOR.PLAYER, packets: 'first', do: [{ type: 'revenant.spear-recharge' }] }
        ],
        name: 'Abyssal Blot',
        actorType: ACTOR.PLAYER,
        timingAnchor: 'castStart',
        timingScale: 'fixed',
        persistsAfterInterrupt: true,
        ticks: [
          { atMs: 960, coefficient: 0.4 },
          { atMs: 1240, coefficient: 0.4 },
          { atMs: 1520, coefficient: 0.4 },
          { atMs: 1800, coefficient: 0.4 },
          { atMs: 2080, coefficient: 0.4 }
        ]
      },
      {
        type: 'condition',
        timingAnchor: 'castStart',
        timingScale: 'fixed',
        actorType: ACTOR.PLAYER,
        persistsAfterInterrupt: true,
        ticks: [
          { atMs: 960, condition: CONDITION.POISONED, stacks: 1, duration: 6 },
          { atMs: 1240, condition: CONDITION.POISONED, stacks: 1, duration: 6 },
          { atMs: 1520, condition: CONDITION.POISONED, stacks: 1, duration: 6 },
          { atMs: 1800, condition: CONDITION.POISONED, stacks: 1, duration: 6 },
          { atMs: 2080, condition: CONDITION.POISONED, stacks: 1, duration: 6 }
        ]
      },
      // Share one impact timing while preserving independent payloads and declaration order.
      ...impactEffects({ atMs: 960, timingAnchor: 'castStart', timingScale: 'fixed', persistsAfterInterrupt: true }, [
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
      ])
    ]
  },
  [ID.ABYSSAL_RAZE]: {
    name: 'Abyssal Raze',
    icon: 'https://render.guildwars2.com/file/632F757C2309C12BCFE99FCCE4BB761FA59AECEE/3379187.png',
    type: 'Weapon',
    weapon: 'Spear',
    slot: 'Weapon_5',
    cooldown: 15,
    // Raze can start again after 760 ms. Alacrity applies to charge recharge only.
    lockouts: [{ group: 'revenant-abyssal-raze', durationMs: 760 }],
    ammo: 3,

    energyCost: 8,
    maximumStacks: 3,
    // Impact reads live Crushing Abyss stacks, emits scaled damage, then grants one stack.
    // A qualifying weapon swap consumes the pool.
    castTimeMs: 600,
    comboFinishers: [
      {
        ownerId: 'revenant',
        finisherType: COMBO_FINISHER.BLAST
      }
    ],
    // The impact captures this packet's stack bonus without rewriting its authored coefficient.
    modifiers: [
      {
        id: 'revenant.abyssal-raze-stacks',
        target: 'strikeDamage',
        operation: 'multiply',
        factor: (context) => context.event?.metadata?.revenantAbyssalRazeDamageFactor ?? 1,
        when: (context) =>
          isGw2PlayerModifierOwnedEvent(context.event) &&
          context.event?.metadata?.revenantAbyssalRazeDamageFactor != null
      }
    ],
    // Share one impact timing while preserving independent payloads and declaration order.
    effects: impactEffects({ atMs: 560, timingAnchor: 'castStart', timingScale: 'fixed' }, [
      {
        type: 'strike',
        coefficient: 1,
        hits: 1,
        damageIncreasePerStack: 0.33,
        name: 'Abyssal Raze',
        actorType: ACTOR.PLAYER
      },
      {
        type: 'condition',
        condition: CONDITION.TORMENT,
        stacks: 1,
        duration: 5,
        actorType: ACTOR.PLAYER
      },
      {
        type: 'condition',
        condition: CONDITION.TORMENT,
        stacks: 2,
        duration: 5,
        actorType: ACTOR.PLAYER,
        metadata: { trigger: 'crushing-abyss' }
      },
      {
        type: 'buff',
        sourceId: 72962,
        kind: 'crushing-abyss',
        duration: 10,
        stacks: 1,
        name: 'Crushing Abyss',
        actorType: ACTOR.PLAYER
      }
    ]),
    // The impact task reads these effects as its payload, so the cast itself emits none.
    effectVariants: [{ when: () => true, transform: () => [] }],
    // This declaration schedules the live-stack impact owned below.
    sideEffects: [
      { on: 'castStart', when: (_runtime, cast) => !cast.cancelledBeforeCommit, do: { type: 'revenant.abyssal-raze' } }
    ]
  }
};

const REVENANT_ABYSSAL_RAZE = 'revenant.abyssal-raze-impact';

/** Remove expired stack timestamps from the owning state before an impact or swap reads the pool. */
function activeCrushingAbyss(runtime: RevenantRuntime): number[] {
  const core = runtime.profession.core;
  core.crushingAbyss = purgeExpiredStacks(core.crushingAbyss, runtime.time);
  return core.crushingAbyss;
}

/**
 * Build a Raze from the caller's sampled stack count. Ordinary impacts scale strike damage and add Torment stacks;
 * weapon-swap triggers keep the base strike damage but still receive the additional Torment.
 */
function abyssalRazePackets(
  runtime: RevenantRuntime,
  skill: RevenantSkill,
  stacks: number,
  activationId?: string,
  triggeredBy = ''
): void {
  const strike = skill.effects?.find((effect) => effect.type === 'strike');
  const conditions = skill.effects?.filter((effect) => effect.type === 'condition') ?? [];
  const baseTorment = conditions.find((effect) => !effect.metadata?.trigger);
  const crushingTorment = conditions.find((effect) => effect.metadata?.trigger === 'crushing-abyss');

  if (strike?.type !== 'strike' || !baseTorment || !crushingTorment)
    throw new Error('Abyssal Raze is missing its declarative effects.');

  const base = strikeEffectCoefficient(strike);
  // A swap consumes the stacks immediately. Its spear strike and Torment land together 1.2 seconds later.
  const common = {
    at: triggeredBy ? gw2Time(runtime.time + 1.2) : runtime.time,
    source: 'revenant',
    sourceId: skill.id,
    actorType: ACTOR.PLAYER,
    skillId: skill.id,
    skillName: skill.name,
    skillWeapon: WEAPON.SPEAR,
    ...(activationId ? { activationId } : {}),
    ...(triggeredBy ? { triggeredBy } : {})
  };
  runtime.effects.emit({
    kind: 'packet',
    event: buildResolverStrike({
      ...common,
      name: triggeredBy ? 'Abyssal Raze - Crushing Abyss' : 'Abyssal Raze',
      coefficient: base,
      metadata: {
        ...strike.metadata,
        // The skill's strikeDamage modifier reads this snapshot during resolution. Later stack grants or consumption
        // cannot change this packet's bonus, and the authored coefficient remains available unchanged.
        revenantAbyssalRazeDamageFactor: triggeredBy ? 1 : 1 + (strike.damageIncreasePerStack || 0) * stacks
      }
    })
  });
  const baseTick = conditionEffectTicks(baseTorment)[0];
  runtime.effects.emit({
    kind: 'packet',
    event: buildResolverCondition({
      ...common,
      name: 'Abyssal Raze - Torment',
      condition: CONDITION.TORMENT,
      stacks: baseTick?.stacks || 0,
      duration: baseTick?.duration || 0
    })
  });

  // Crushing Abyss adds a separate Torment application by stack count; it does not extend the base application's duration.
  if (stacks > 0) {
    const crushingTick = conditionEffectTicks(crushingTorment)[0];
    runtime.effects.emit({
      kind: 'packet',
      event: buildResolverCondition({
        ...common,
        name: 'Abyssal Raze - Crushing Abyss Torment',
        condition: CONDITION.TORMENT,
        stacks: (crushingTick?.stacks || 0) * stacks,
        duration: crushingTick?.duration || 0
      })
    });
  }
}

/** A committed Abyssal Raze resolves at its authored impact, reading the stacks that exist at that instant. */
function startRevenantAbyssalRaze(runtime: RevenantRuntime, cast: RuntimeCast<RevenantSkill>): void {
  const strike = cast.skill.effects?.find((effect) => effect.type === 'strike');

  if (!strike) throw new Error('Abyssal Raze is missing its strike effect.');

  // Carry the activation identity, but defer reading stacks until impact so intervening expiry or swaps take effect.
  runtime.schedule(REVENANT_ABYSSAL_RAZE, gw2Time(cast.start + (effectFirstAtMs(strike) || 0) / 1000), {
    activationId: cast.id
  });
}

/** Impact packets use the current stack count; the impact then grants one more Crushing Abyss stack. */
function revenantAbyssalRazeImpact(runtime: RevenantRuntime, data: unknown): void {
  const skill = runtime.helpers.skillsById.get(ID.ABYSSAL_RAZE);

  if (!skill) return;

  const { activationId } = data as { activationId: string };
  // Capture and emit damage before adding this impact's stack: a Raze cannot benefit from its own new stack.
  const stacks = activeCrushingAbyss(runtime).length;
  abyssalRazePackets(runtime, skill, stacks, activationId);
  const effect = skill.effects?.find((candidate) => candidate.type === 'buff' && candidate.kind === 'crushing-abyss');

  if (effect?.type !== 'buff') throw new Error('Abyssal Raze is missing Crushing Abyss.');

  const maximum = Math.max(0, skill.maximumStacks || 0);
  const duration = Math.max(0, effect.duration || 0);

  if (!maximum || !duration) return;

  // Every Raze hit restarts the whole stack timer, including hits at the cap.
  runtime.profession.core.crushingAbyss = grantTimedStacks([], {
    at: runtime.time,
    expiresAt: gw2Time(runtime.time + duration),
    count: Math.min(stacks + 1, maximum),
    maximumStacks: maximum,
    retain: 'latest-expiry'
  });
  const effectId = effect.sourceId ?? ID.ABYSSAL_RAZE;
  const effectName = effect.name || 'Crushing Abyss';
  runtime.effects.emit({
    kind: 'packet',
    event: {
      ...{
        type: 'buff',
        at: runtime.time,
        source: 'revenant',
        sourceId: ID.ABYSSAL_RAZE,
        actorType: ACTOR.PLAYER,
        skillId: effectId,
        skillName: effectName,
        activationId,
        icon: skill.icon,
        name: effectName,
        kind: 'crushing-abyss',
        duration,
        stacks: 1
      },
      fixedDuration: true
    }
  });
  runtime.effects.emit({
    kind: 'announcement',
    log: true,
    attribution: {
      source: 'revenant',
      sourceId: ID.ABYSSAL_RAZE,
      actorType: ACTOR.PLAYER,
      skillId: effectId,
      skillName: effectName
    },
    announcement: {
      at: runtime.time,
      sourceSkill: skill.name,
      icon: skill.icon,
      name: effectName,
      detail: `${runtime.profession.core.crushingAbyss.length}/${maximum} stacks`,
      type: 'skill'
    }
  });
}

/** Swapping between identical weapon types, including Spear to Spear, preserves Crushing Abyss and its expiry. */
function sameWeaponSets(runtime: RevenantRuntime): boolean {
  const set = (index: number) => gw2ConfiguredWeaponSet(runtime.config, index).map((weapon) => weapon || '');
  return JSON.stringify(set(1)) === JSON.stringify(set(2));
}

/** A committed swap to different weapon types consumes a full pool for a base-damage Raze with stack-scaled Torment. */
function completeRevenantCrushingAbyssSwap(runtime: RevenantRuntime, cast: RuntimeCast<RevenantSkill>): void {
  const skill = runtime.helpers.skillsById.get(ID.ABYSSAL_RAZE);

  if (!skill) return;

  const maximum = Math.max(0, skill.maximumStacks || 0);

  if (activeCrushingAbyss(runtime).length < maximum || sameWeaponSets(runtime)) return;

  // Spend the pool before emitting the proc, passing the consumed count explicitly so Torment retains its bonus.
  runtime.profession.core.crushingAbyss = [];
  abyssalRazePackets(runtime, skill, maximum, cast.id, 'Swap Weapons');
}

/** The first landed hit of a spear skill reduces Abyssal Raze's live recharge by its authored seconds. */
function reactRevenantSpearRecharge(runtime: RevenantRuntime, event: Gw2ResolverEvent): void {
  const source = runtime.helpers.skillsById.get(Number(event.skillId));
  const seconds = source?.rechargeReduction || 0;
  const raze = runtime.helpers.skillsById.get(ID.ABYSSAL_RAZE);

  if (!source || !seconds || !raze || !(Number(raze.cooldown) > 0)) return;

  // Spear reductions are authored in base seconds; the shared controller converts them to tracked recharge time.
  const reducedBy = runtime.cooldownController.reduceSkillRecharge(raze, seconds, runtime.time);

  // Report the actual reduction applied; a ready skill has no outstanding recharge to reward or announce.
  if (reducedBy <= 0) return;

  const cooldownReduction = Number(reducedBy.toFixed(3));
  runtime.effects.emit({
    kind: 'announcement',
    log: true,
    attribution: {
      source: 'revenant',
      sourceId: source.id,
      actorType: ACTOR.PLAYER,
      skillId: source.id,
      skillName: source.name
    },
    announcement: {
      at: runtime.time,
      sourceSkill: source.name,
      icon: source.icon || '',
      name: `${source.name} - Abyssal Raze recharge`,
      detail: `${cooldownReduction}s`,
      cooldownReduction,
      type: 'skill'
    },
    cause: event
  });
}

/** Spear owns Crushing Abyss initialization, live impact scaling, recharge rewards, and swap consumption. */
export const spearLifecycle = {
  initialize(runtime) {
    // Initial Crushing Abyss feeds the same expiring pool read by Raze and consumed by weapon swap.
    for (const buff of runtime.config.initialBuffs ?? []) {
      if (buff.kind !== 'crushing-abyss') continue;

      const skill = runtime.helpers.skillsById.get(ID.ABYSSAL_RAZE)!;
      runtime.profession.core.crushingAbyss = grantTimedStacks([], {
        at: runtime.time,
        expiresAt: gw2Time(runtime.time + buff.duration),
        count: buff.stacks,
        maximumStacks: Number(skill.maximumStacks),
        retain: 'latest-expiry'
      });
    }
  },
  sideEffectHandlers: {
    'revenant.abyssal-raze'(runtime, context) {
      // Cast acceptance schedules the impact task; the skill's effect variant suppresses duplicate ordinary emission.
      if (context.kind === 'cast') startRevenantAbyssalRaze(runtime, context.cast);
    },
    'revenant.spear-recharge'(runtime, context) {
      // The qualifying hit's effect reaction supplies the source event used to attribute the recharge reward.
      if (context.kind === 'effect') reactRevenantSpearRecharge(runtime, context.trigger.event);
    }
  },
  onCastCommit(runtime, cast) {
    if (cast.skill.id === SHARED_SKILL_IDS.SWAP_WEAPONS) completeRevenantCrushingAbyssSwap(runtime, cast);
  },
  tasks: { [REVENANT_ABYSSAL_RAZE]: revenantAbyssalRazeImpact }
} satisfies RuntimeHooks<RevenantRuntimeState, RevenantSkill>;
