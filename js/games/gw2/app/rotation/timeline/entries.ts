/** Resolves weapon lines and each command's displayed skill, name, and icon for the timeline and its image export. */
import { resolveEntryDisplaySkill, resolveEntrySkill } from '#gw2/app/rotation/editing/actions.js';
import {
  rotationEntryName,
  timelineItem,
  timelineWeaponRows,
  type TimelineItem,
  type TimelineRow
} from '#gw2/app/rotation/timeline/model.js';
import { ACTION_ICONS, COMBAT_START_ICON, COOLDOWN_RESET_ICON, WAIT_ICON } from '#gw2/app/shared/icons.js';
import { PLACEHOLDER_ICON } from '#gw2/app/shared/placeholder-icon.js';
import type { ProfessionAppState } from '#gw2/app/types.js';
import type { RotationCommand } from '#gw2/platform/builds/rotation.js';
import type { Gw2CanonicalBuild } from '#gw2/platform/builds/types.js';
import { PRECAST_EFFECTS, ROTATION_BUFFS } from '#gw2/platform/equipment/rotation-effects.js';
import type { SimulationStep } from '#gw2/platform/results/types.js';
import type { Skill } from '#gw2/platform/skills/types.js';

/** Partitions commands by weapon set and transformation so events can be placed on their owning line. */
export function timelineCommandRows(
  app: ProfessionAppState,
  build: Gw2CanonicalBuild,
  steps: ReadonlyMap<number, SimulationStep>
): TimelineRow[] {
  const startingWeaponSet = build.startingWeaponSet;
  const specialization = app.adapter.eliteSpecialization(build);
  const startingWeaponLine =
    app.profession.ui.timelineWeaponLineTransition({
      catalog: app.activeCatalog,
      initial: true,
      build,
      specialization,
      weaponSet: startingWeaponSet,
      weaponLine: null
    }) ?? null;
  const hasSecondWeaponSet = Boolean(build.alternateWeapons?.[0]);
  return timelineWeaponRows(build.rotation, {
    startingWeaponSet,
    startingWeaponLine,
    isWeaponSwap(_entry, index) {
      // Step observations preserve confirmed swaps after target death without predicting rejected inputs or kit exits.
      return hasSecondWeaponSet && steps.get(index)?.weaponSwapTo != null;
    },
    skillName: (entry) => resolveEntrySkill(app, entry)?.name || rotationEntryName(entry),
    weaponLineTransition: (entry, current, index) => {
      const item = timelineItem(entry);
      const step = steps.get(index);

      if (step?.invalid) return undefined;

      const skill =
        (step?.skillId == null ? undefined : app.activeCatalog.skillsById.get(step.skillId)) ??
        resolveEntrySkill(app, item.command);
      return app.profession.ui.timelineWeaponLineTransition({
        catalog: app.activeCatalog,
        entry: item.command,
        skill,
        build,
        specialization,
        ...current
      });
    }
  });
}

export interface TimelineEntryDisplay {
  readonly item: TimelineItem;
  readonly skill: Skill | undefined;
  readonly effect:
    | (typeof PRECAST_EFFECTS)[keyof typeof PRECAST_EFFECTS]
    | (typeof ROTATION_BUFFS)[keyof typeof ROTATION_BUFFS]
    | null;
  readonly display: string;
  readonly icon: string;
}

/** Names and icons a command by the skill that actually ran, so trait-selected variants differ from saved commands. */
export function timelineEntryDisplay(
  app: ProfessionAppState,
  build: Gw2CanonicalBuild,
  entry: RotationCommand,
  index: number,
  step: SimulationStep | undefined
): TimelineEntryDisplay {
  const item = timelineItem(entry);
  const skill = resolveEntryDisplaySkill(app, item.command, step?.invalid ? undefined : step?.skillId);
  const effect =
    entry.type === 'precast' ? PRECAST_EFFECTS[entry.relic] : entry.type === 'buff' ? ROTATION_BUFFS[entry.buff] : null;
  const display =
    effect?.name ??
    (item.type === 'wait'
      ? 'Wait'
      : item.type === 'combat-start'
        ? 'Combat Start'
        : item.type === 'cooldown-reset'
          ? 'Cooldown Reset'
          : String(skill?.displayName || skill?.name || item.name));
  const defaultIcon =
    effect?.icon ??
    (item.type === 'wait'
      ? WAIT_ICON
      : item.type === 'combat-start'
        ? COMBAT_START_ICON
        : item.type === 'cooldown-reset'
          ? COOLDOWN_RESET_ICON
          : skill?.icon || (skill?.name ? ACTION_ICONS[skill.name] : '') || PLACEHOLDER_ICON);
  const icon =
    app.profession.ui.timelineSkillIcon?.({
      entry: item.command,
      index,
      rotation: build.rotation,
      build,
      catalog: app.activeCatalog,
      skill
    }) || defaultIcon;
  return { item, skill, effect, display, icon };
}
