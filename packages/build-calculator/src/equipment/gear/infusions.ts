/** Owns infusion constants shared by build calculation and the gear controls. */
export const INFUSION_BONUS = 5;

/** Exclude bonuses without discarding the saved allocation used when infusions are re-enabled. */
export function includedInfusions<T>(build: { includeInfusions?: boolean; infusions?: readonly T[] }): readonly T[] {
  return build.includeInfusions === false ? [] : build.infusions || [];
}

export const INFUSION_STATS = [
  'Power',
  'Precision',
  'Condition Damage',
  'Expertise',
  'Concentration',
  'Healing Power',
  'Vitality',
  'Toughness'
];

export interface Gw2BuildInfusion {
  stat: string;
  count: number;
}

/** Apply the shared infusion budget to saved builds and editor selections. */
export function normalizeInfusions(value: unknown, fallback: readonly Gw2BuildInfusion[] = []): Gw2BuildInfusion[] {
  const source = Array.isArray(value) ? value : fallback;
  const valid = source.filter(
    (entry) => entry && typeof entry === 'object' && !Array.isArray(entry) && INFUSION_STATS.includes(entry.stat)
  );

  if (source.length && !valid.length) return normalizeInfusions(fallback, []);

  // Combine duplicate stats and retain the two largest allocations before dropping unused rows.
  const byStat = new Map<string, number>();
  for (const entry of valid) {
    byStat.set(
      entry.stat,
      (byStat.get(entry.stat) || 0) + Math.min(18, Math.max(0, Math.trunc(Number(entry.count) || 0)))
    );
  }

  const entries = [...byStat].map(([stat, count]) => ({ stat, count }));

  if (entries.length > 2) entries.sort((a, b) => b.count - a.count);

  let remaining = 18;
  const infusions = entries.slice(0, 2).map(({ stat, count }) => {
    count = Math.min(count, remaining);
    remaining -= count;
    return { stat, count };
  });
  // Empty or single-stat builds still expose exactly two rows without adding attribute bonuses.
  for (const stat of INFUSION_STATS) {
    if (infusions.length === 2) break;

    if (!infusions.some((entry) => entry.stat === stat)) infusions.push({ stat, count: 0 });
  }

  return infusions;
}
