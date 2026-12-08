import { hasTrait } from '#gw2/platform/builds/selected-traits.js';
import { WEAPON } from '#gw2/platform/constants.js';
import { effectTicks, type SkillEffect } from '#gw2/platform/effects/types.js';
import { gw2ConfiguredWeaponSet } from '#gw2/platform/equipment/weapons/loadout.js';
import type { Gw2Config } from '#gw2/platform/simulation/config.js';
import { WARRIOR_TRAIT_IDS as TRAIT } from '#gw2/professions/warrior/data/ids.js';
import type { WarriorSkill } from '#gw2/professions/warrior/types.js';

/** Cast duration and commit timing share the trait's active-offhand requirement. */
export function warriorDualWieldingActive(config: Gw2Config | undefined, activeWeaponSet: number): boolean {
  const offhand = gw2ConfiguredWeaponSet(config, activeWeaponSet)[1];
  return (
    hasTrait(config, TRAIT.DUAL_WIELDING) &&
    [WEAPON.AXE, WEAPON.DAGGER, WEAPON.MACE, WEAPON.SWORD].some((weapon) => weapon === offhand)
  );
}

/** Select trait-specific commitment, recovery release and packet timing for replay and log reconstruction. */
export function resolveWarriorDualWieldSkill<TSkill extends WarriorSkill>(
  skill: TSkill,
  config: Gw2Config | undefined,
  activeWeaponSet: number
): TSkill {
  const offsets = skill.dualWieldEffectOffsetsMs;

  // Warrior validates its measured map before selecting it; numeric scalar bounds come from its catalog fields.
  if (
    offsets != null &&
    (typeof offsets !== 'object' ||
      Array.isArray(offsets) ||
      Object.entries(offsets).some(
        ([from, to]) =>
          !Number.isFinite(Number(from)) || Number(from) < 0 || typeof to !== 'number' || !Number.isFinite(to) || to < 0
      ))
  )
    throw new TypeError(`Skill ${skill.id} has invalid dualWieldEffectOffsetsMs.`);

  if (!warriorDualWieldingActive(config, activeWeaponSet)) return skill;

  if (!offsets && skill.dualWieldInterruptCommitMs == null && skill.dualWieldInterruptLockoutRelease == null)
    return skill;

  // Fixed recovery anchors already follow the full cast end; only explicitly measured start offsets are replaced.
  const effects = offsets
    ? skill.effects?.map((effect) => {
        if (effect.timingAnchor !== 'castStart') return effect;

        const measured = (atMs: number): number => {
          const value = offsets[atMs];

          if (!Number.isFinite(value)) throw new TypeError(`${skill.name} has no Dual Wielding offset for ${atMs} ms.`);

          return value;
        };

        return {
          ...effect,
          timingScale: 'fixed' as const,
          ...(effect.atMs == null ? {} : { atMs: measured(effect.atMs) }),
          ...(effectTicks(effect)
            ? { ticks: effectTicks(effect)!.map((tick) => ({ ...tick, atMs: measured(tick.atMs) })) }
            : {})
        } as SkillEffect;
      })
    : skill.effects;
  return {
    ...skill,
    ...(skill.dualWieldInterruptCommitMs == null ? {} : { interruptCommitMs: skill.dualWieldInterruptCommitMs }),
    ...(skill.dualWieldInterruptLockoutRelease == null
      ? {}
      : { interruptLockoutReleaseExactMs: skill.dualWieldInterruptLockoutRelease }),
    ...(offsets ? { effects } : {})
  };
}
