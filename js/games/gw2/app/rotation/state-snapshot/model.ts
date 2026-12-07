/** Builds the app-owned snapshot at the insertion cursor or rotation end. */
import { activeSpecialization, palettePlanningResult } from '#gw2/app/rotation/context.js';
import { procStackLabel } from '#gw2/app/rotation/timeline/model.js';
import type { ProfessionAppState } from '#gw2/app/types.js';
import { effectStateValue } from '#gw2/platform/combat/effect-state.js';
import {
  isRotationBuff,
  PRECAST_EFFECTS,
  ROTATION_BUFFS,
  SHARED_FGS_KIND
} from '#gw2/platform/equipment/rotation-effects.js';
import type { Gw2ResolverEvent } from '#gw2/platform/events/resolver-event.js';
import type { RotationStateSnapshotItem } from '#gw2/platform/profession-presentation/types.js';
import { criticalChanceEventAt } from '#gw2/platform/results/result-queries.js';

function percent(value: number, signed = false): string {
  const numeric = Number(value || 0) * 100;
  const rounded = numeric
    .toFixed(2)
    .replace(/\.00$/, '')
    .replace(/(\.\d)0$/, '$1');
  return `${signed && numeric > 0 ? '+' : ''}${rounded}%`;
}

/** Formats critical-chance contributors and cap behavior for snapshot hover text. */
export function criticalChanceTooltip(event: Gw2ResolverEvent, heading: string): string {
  const lines = [heading];
  for (const [index, contributor] of (event.criticalChanceContributors || []).entries()) {
    lines.push(`${contributor.label}: ${percent(contributor.amount, index > 0)}`);
  }

  const finalChance = Number(event.criticalChance || 0);
  const beforeCap = Number(event.criticalChanceBeforeCap ?? finalChance);

  if (Math.abs(beforeCap - finalChance) > 1e-12) {
    lines.push(`Before cap: ${percent(beforeCap)}`);
  }

  lines.push(`Final: ${percent(finalChance)}`);
  return lines.join('\n');
}

export function rotationStateSnapshot(app: ProfessionAppState): {
  readonly items: RotationStateSnapshotItem[];
  readonly atInsertion: boolean;
  readonly timeMs: number;
} {
  const result = app.analysis.state.results;
  const preview = palettePlanningResult(app);
  const state = preview?.planningState;
  const timeMs = Number(state?.atSeconds || 0) * 1000;
  const rotationLength = app.build.rotation.length;
  const atInsertion = app.rotationInsertionIndex != null && app.rotationInsertionIndex !== rotationLength;

  const items: RotationStateSnapshotItem[] = [];

  // No accepted cursor observation means no timestamped state, including event-derived critical chance.
  if (!state) return { items, atInsertion, timeMs };

  const criticalEvent = criticalChanceEventAt(result, timeMs);

  if (criticalEvent) {
    const critical = Number(criticalEvent.criticalChance);
    const heading = atInsertion
      ? 'Critical strike chance of the next strike at the insertion point'
      : 'Critical strike chance of the last strike in the rotation';
    items.push({
      id: 'critical-chance',
      label: 'Crit chance',
      value: `${Math.round(critical * 100)}%`,
      title: criticalChanceTooltip(criticalEvent, heading)
    });
  }

  // Relic proc deadlines include refreshes and surviving precast buffs; ignore activations after the cursor.
  const relicExpirations = new Map<string, number>();
  const relicStacks = new Map<string, string>();
  for (const proc of (preview?.procSteps || [])
    .filter((step) => step.type === 'relic_proc' && step.skill !== PRECAST_EFFECTS.Vass.name && step.start <= timeMs)
    .sort((left, right) => left.start - right.start)) {
    // Consumption ends the old pool immediately, even without a future expiration deadline.
    if (proc.effectState?.stacks === 0) {
      relicExpirations.delete(proc.skill);
      relicStacks.delete(proc.skill);
      continue;
    }

    if (!(Number(proc.expiresAt) > timeMs)) continue;

    relicExpirations.set(proc.skill, Math.max(relicExpirations.get(proc.skill) || 0, Number(proc.expiresAt)));

    // Chronological replay keeps the latest stack count even when records arrive out of order.
    relicStacks.set(proc.skill, procStackLabel(proc));
  }

  for (const [name, expiresAt] of relicExpirations) {
    const stacks = relicStacks.get(name);
    const remaining = `${((expiresAt - timeMs) / 1000).toFixed(1)}s`;
    items.push({
      id: `relic:${name}`,
      label: name,
      value: stacks ? `${stacks} stacks` : remaining,
      title: stacks ? `${name}: ${stacks} stacks, ${remaining} remaining` : `${name} buff time remaining`
    });
  }

  // Shared grants and consumable charges come from accepted state, including removals at this cursor.
  for (const effect of state.effects) {
    if (effect.kind !== 'relic-vass' && effect.kind !== SHARED_FGS_KIND && !effect.kind.startsWith('food-proc-'))
      continue;

    const active = effectStateValue(effect, state.atSeconds);

    if (!active.count) continue;

    const buff = effect.kind === SHARED_FGS_KIND ? 'fiery-greatsword' : effect.kind.slice('food-proc-'.length);
    const definition =
      effect.kind === 'relic-vass' ? PRECAST_EFFECTS.Vass : isRotationBuff(buff) ? ROTATION_BUFFS[buff] : undefined;

    if (!definition) continue;

    const remaining = active.expiresAt == null ? '' : (active.expiresAt - state.atSeconds).toFixed(1) + 's';
    items.push({
      id: effect.kind,
      label: definition.name,
      icon: definition.icon,
      value: effect.kind === 'relic-vass' ? active.count + ' charges' : remaining,
      title: definition.name + ', ' + remaining + ' remaining'
    });
  }

  items.push(
    ...app.profession.ui.rotationStateSnapshot({
      // Keep profiles and modifiers on one selected patch, as simulation and tooltips do.
      balanceContext: app.patch.balanceContext,
      specialization: activeSpecialization(app),
      professionState: state?.profession,
      planningState: state,
      atSeconds: timeMs / 1000,
      build: app.build,
      result
    })
  );
  return { items, atInsertion, timeMs };
}
