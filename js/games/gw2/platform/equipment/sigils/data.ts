/** Attach display icons and combat procs to the shared sigil stats. */
import { SIGIL_IDS, SIGIL_STATS } from '@kadenar/gw2-build-calculator/equipment';

import { BOON, CONDITION } from '#gw2/platform/constants.js';
import { SIGIL_ICONS } from '#gw2/platform/equipment/icons.js';
import type { Gw2SigilDataEntry, Gw2SigilProc } from '#gw2/platform/equipment/sigils/types.js';

export const SIGIL_DATA: Readonly<Record<string, Gw2SigilDataEntry>> = Object.fromEntries(
  Object.entries(SIGIL_STATS).map(([name, stats]) => [name, { ...stats, icon: SIGIL_ICONS[name] }])
);

/** Runtime rules use item IDs; names remain the public build and display vocabulary. */
export const SIGIL_BY_ID: Readonly<Record<number, Gw2SigilDataEntry & { readonly name: string }>> = Object.freeze(
  Object.fromEntries(Object.entries(SIGIL_DATA).map(([name, data]) => [data.id, { ...data, name }]))
);

export const SIGIL_PROCS: Readonly<Record<number, Gw2SigilProc>> = Object.freeze({
  // Strength grants ordinary Might so live boon duration and attribute queries apply to each earned stack.
  [SIGIL_IDS.STRENGTH]: {
    trigger: 'crit',
    cooldown: 1,
    effect: 'boon',
    boon: BOON.MIGHT,
    stacks: 1,
    duration: 10,
    icon: SIGIL_BY_ID[SIGIL_IDS.STRENGTH].icon
  },
  // Frailty shares Ice's positional eligibility and applies ordinary duration-scaled Vulnerability.
  [SIGIL_IDS.FRAILTY]: {
    trigger: 'strike',
    cooldown: 2,
    effect: 'condition',
    condition: CONDITION.VULNERABILITY,
    stacks: 2,
    duration: 8,
    icon: SIGIL_BY_ID[SIGIL_IDS.FRAILTY].icon
  },
  [SIGIL_IDS.AIR]: {
    trigger: 'crit',
    cooldown: 3,
    effect: 'strike',
    coefficient: 1.1,
    canCrit: false,
    icon: SIGIL_BY_ID[SIGIL_IDS.AIR].icon
  },
  [SIGIL_IDS.TORMENT]: {
    trigger: 'crit',
    cooldown: 5,
    effect: 'condition',
    condition: CONDITION.TORMENT,
    stacks: 2,
    duration: 5,
    icon: SIGIL_BY_ID[SIGIL_IDS.TORMENT].icon
  },
  [SIGIL_IDS.EARTH]: {
    trigger: 'crit',
    cooldown: 2,
    effect: 'condition',
    condition: CONDITION.BLEEDING,
    stacks: 1,
    duration: 6,
    icon: SIGIL_BY_ID[SIGIL_IDS.EARTH].icon
  },
  [SIGIL_IDS.BLIGHT]: {
    trigger: 'crit',
    cooldown: 8,
    effect: 'condition',
    condition: CONDITION.POISONED,
    stacks: 2,
    duration: 4,
    icon: SIGIL_BY_ID[SIGIL_IDS.BLIGHT].icon
  },
  [SIGIL_IDS.DOOM]: {
    trigger: 'swap',
    cooldown: 9,
    effect: 'next-hit-condition',
    condition: CONDITION.POISONED,
    stacks: 3,
    duration: 8,
    icon: SIGIL_BY_ID[SIGIL_IDS.DOOM].icon
  },
  [SIGIL_IDS.GEOMANCY]: {
    trigger: 'swap',
    cooldown: 9,
    effect: 'strike-condition',
    coefficient: 0.25,
    canCrit: true,
    condition: CONDITION.BLEEDING,
    stacks: 3,
    duration: 8,
    icon: SIGIL_BY_ID[SIGIL_IDS.GEOMANCY].icon
  },
  [SIGIL_IDS.HYDROMANCY]: {
    trigger: 'swap',
    cooldown: 9,
    effect: 'strike-condition',
    coefficient: 1,
    canCrit: true,
    condition: CONDITION.CHILLED,
    stacks: 1,
    duration: 2,
    icon: SIGIL_BY_ID[SIGIL_IDS.HYDROMANCY].icon
  },
  [SIGIL_IDS.MISCHIEF]: {
    // Snowballs select distinct foes, so the single simulated target receives one critical-capable hit and blind.
    trigger: 'swap',
    cooldown: 9,
    effect: 'strike-condition',
    coefficient: 0.15,
    canCrit: true,
    projectile: true,
    condition: CONDITION.BLINDNESS,
    stacks: 1,
    duration: 2,
    icon: SIGIL_BY_ID[SIGIL_IDS.MISCHIEF].icon
  },
  [SIGIL_IDS.ICE]: {
    // Chills on a flanking strike or against a defiant foe; runtime checks the target before claiming the ICD.
    trigger: 'strike',
    cooldown: 10,
    effect: 'condition',
    condition: CONDITION.CHILLED,
    stacks: 1,
    duration: 2,
    icon: SIGIL_BY_ID[SIGIL_IDS.ICE].icon
  },
  [SIGIL_IDS.ENERGY]: {
    trigger: 'swap',
    cooldown: 9,
    effect: 'endurance',
    amount: 50,
    icon: SIGIL_BY_ID[SIGIL_IDS.ENERGY].icon
  },
  [SIGIL_IDS.SEVERANCE]: {
    trigger: 'control',
    cooldown: 1,
    effect: 'severance',
    duration: 4,
    icon: SIGIL_BY_ID[SIGIL_IDS.SEVERANCE].icon
  },
  // Golem fights have no kills, so the rotation's Sigil of Frenzy buff entry stands in for each kill.
  [SIGIL_IDS.FRENZY]: {
    trigger: 'kill',
    cooldown: 10,
    effect: 'recharge',
    amount: 2,
    icon: SIGIL_BY_ID[SIGIL_IDS.FRENZY].icon
  }
});
