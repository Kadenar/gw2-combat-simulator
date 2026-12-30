/** Sigil of Frenzy recharges the skills on the current bar when the player kills an enemy. */
import { SIGIL_IDS } from '@kadenar/gw2-build-calculator/equipment';

import { isInternalCooldownReady } from '#gw2/platform/combat/procs/registry.js';
import { ACTOR } from '#gw2/platform/constants.js';
import { SIGIL_BY_ID, SIGIL_PROCS } from '#gw2/platform/equipment/sigils/data.js';
import type { Gw2Runtime } from '#gw2/platform/simulation/runtime-state.js';
import type { Skill, SkillId } from '#gw2/platform/skills/types.js';

const FRENZY = SIGIL_IDS.FRENZY;
const COOLDOWN_KEY = `sigil.${FRENZY}`;
const NAME = `Sigil of ${SIGIL_BY_ID[FRENZY].name}`;

/** A kill during the internal cooldown grants nothing, so the rotation entry reports it instead of hiding it. */
export function sigilOfFrenzyRecharging(runtime: Pick<Gw2Runtime, 'mechanics' | 'time'>): boolean {
  return !isInternalCooldownReady(runtime.time, runtime.mechanics.procs.deadline(COOLDOWN_KEY));
}

/**
 * Skills hidden by the other weapon set or a profession form keep their recharge. Weapon swap is not a skill. Linked
 * magazine faces share one pool, which recharges once when any face is on the bar.
 */
export function triggerSigilOfFrenzy(runtime: Gw2Runtime, skillOnBar: (skill: Skill) => boolean): void {
  const proc = SIGIL_PROCS[FRENZY];
  runtime.mechanics.procs.claimCooldown(COOLDOWN_KEY, runtime.time, proc.cooldown);
  const cooldowns = runtime.cooldownController;
  cooldowns.refresh(runtime.time);
  const pools = new Map<SkillId, Skill>();
  for (const id of [...cooldowns.cooldownSkillIds()]) {
    const skill = runtime.helpers.skillsById.get(id);
    const pool = cooldowns.rechargePoolId(id);

    if (!skill || skill.inputCategory === 'weapon-swap' || pools.has(pool) || !skillOnBar(skill)) continue;

    pools.set(pool, skill);
  }

  let reducedBy = 0;
  for (const skill of pools.values()) reducedBy += cooldowns.reduceSkillRecharge(skill, proc.amount ?? 0, runtime.time);

  runtime.effects.emit({
    kind: 'announcement',
    log: true,
    attribution: { source: 'Sigil', sourceId: COOLDOWN_KEY, actorType: ACTOR.PLAYER },
    announcement: {
      type: 'sigil',
      name: NAME,
      at: runtime.time,
      detail: '',
      icon: proc.icon || '',
      cooldownReduction: reducedBy
    }
  });
}
