import { CONDITION, WEAPON } from '#gw2/platform/constants.js';
import type { MesmerCloneAttack } from '#gw2/professions/mesmer/core/mechanics/illusions/types.js';
import { axeCloneAttack } from '#gw2/professions/mesmer/core/skills/weapons/axe-clone.js';
import { MESMER_SKILL_IDS as ID } from '#gw2/professions/mesmer/data/ids.js';

/** Dagger clones retain their own attack strength, payloads, and cadence independently of player attacks. */
const daggerCloneAttack = {
  id: ID.FLYING_CUTTER,
  name: 'Flying Cutter',
  coefficient: 0.5,
  hits: 1,
  // Include the clone's startup and projectile travel before its first impact.
  firstAttackDelay: 1.56,
  interval: 1.6,
  weaponStrength: 26.5
} satisfies MesmerCloneAttack;

/** Greatsword clones retain their own attack strength, payloads, and cadence independently of player attacks. */
const greatswordCloneAttack = {
  id: ID.SPATIAL_SURGE,
  name: 'Spatial Surge',
  firstAttackDelay: 1.14,
  ticks: [
    { atMs: 520, coefficient: 0.8 / 3 },
    { atMs: 760, coefficient: 0.8 / 3 },
    { atMs: 1000, coefficient: 0.8 / 3 }
  ],
  interval: 3.44,
  weaponStrength: 26.5
} satisfies MesmerCloneAttack;

/** Rifle clones retain their own attack strength, payloads, and cadence independently of player attacks. */
const rifleCloneAttack = {
  id: ID.FRIENDLY_FIRE,
  name: 'Friendly Fire',
  coefficient: 0.5,
  hits: 1,
  interval: 1.2,
  weaponStrength: 26.5
} satisfies MesmerCloneAttack;

/** Scepter clones retain their own attack strength, payloads, and cadence independently of player attacks. */
const scepterCloneAttack = {
  id: ID.ETHER_BOLT,
  name: 'Ether Bolt',
  coefficient: 0.5,
  hits: 1,
  interval: 2,
  weaponStrength: 34,
  conditions: [{ type: 'condition', condition: CONDITION.TORMENT, duration: 4, stacks: 1 }]
} satisfies MesmerCloneAttack;

/** Spear clones retain their own attack strength, payloads, and cadence independently of player attacks. */
const spearCloneAttack = {
  weaponStrength: 26.3,
  // Clone startup and the pause before restarting the chain prevent excess Sharper Images procs.
  firstAttackDelay: 1.68,
  sequence: [
    { id: ID.PSYCUT, name: 'Psycut', coefficient: 1, hits: 1, interval: 1.64 },
    { id: ID.PSYSTRIKE, name: 'Psystrike', coefficient: 1, hits: 1, interval: 0.64 },
    {
      id: ID.MIND_PIERCE,
      name: 'Mind Pierce',
      // The clone finisher retains the clone's basic strike strength, unlike the player's finisher.
      coefficient: 1,
      hits: 1,
      interval: 0.92
    }
  ]
} satisfies MesmerCloneAttack;

// Each impact applies its own condition, including a bounce that arrives after the clone shatters.
const staffImpacts = [
  { atMs: 80, condition: CONDITION.TORMENT },
  { atMs: 240, condition: CONDITION.CONFUSION }
];

const staffCloneAttack = {
  id: ID.WINDS_OF_CHAOS,
  name: 'Winds of Chaos',
  firstAttackDelay: 1.2,
  windupMs: 720,
  ticks: staffImpacts.map(({ atMs }) => ({ atMs, coefficient: 0.49 / staffImpacts.length })),
  interval: 2.24,
  weaponStrength: 26,
  conditions: staffImpacts.map((impact) => ({ type: 'condition' as const, ...impact, duration: 2, stacks: 1 }))
} satisfies MesmerCloneAttack;

/** Sword clones retain their own attack strength, payloads, and cadence independently of player attacks. */
const swordCloneAttack = {
  weaponStrength: 20.5,
  firstAttackDelay: 2.48,
  sequence: [
    { id: ID.MIND_SLASH, name: 'Mind Slash', coefficient: 0.75, hits: 1, interval: 0.8266666666666667 },
    { id: ID.MIND_GASH, name: 'Mind Gash', coefficient: 0.75, hits: 1, interval: 0.8266666666666667 },
    { id: ID.MIND_STAB, name: 'Mind Stab', coefficient: 0.12, hits: 1, interval: 0.8266666666666667 }
  ]
} satisfies MesmerCloneAttack;

/** Shared clone execution selects weapon-owned data without importing weapon execution modules. */
export const MESMER_CORE_CLONE_ATTACKS: Readonly<Record<string, MesmerCloneAttack>> = Object.freeze({
  [WEAPON.AXE]: axeCloneAttack,
  [WEAPON.DAGGER]: daggerCloneAttack,
  [WEAPON.GREATSWORD]: greatswordCloneAttack,
  [WEAPON.RIFLE]: rifleCloneAttack,
  [WEAPON.SCEPTER]: scepterCloneAttack,
  [WEAPON.SPEAR]: spearCloneAttack,
  [WEAPON.STAFF]: staffCloneAttack,
  [WEAPON.SWORD]: swordCloneAttack
});
