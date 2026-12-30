import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const API_URL = 'https://api.guildwars2.com/v2/professions?ids=all&v=latest&lang=en';
// Keep removed Necromancer skills out of chat-code mappings when the API snapshot is refreshed.
const REMOVED_NECROMANCER_SKILL_IDS = new Set([10543, 10600, 10602, 10606, 10608]);
const OUTPUT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../packages/build-calculator/src/templates/palette-data.ts'
);

/** Preserve palette ordering and the supported Conduit input while omitting retired Necromancer identities. */
export function paletteEntries(profession) {
  return profession.skills_by_palette
    .map(([paletteId, skillId]) => [paletteId, profession.code === 9 && paletteId === 4564 ? 77141 : skillId])
    .filter(([, skillId]) => !REMOVED_NECROMANCER_SKILL_IDS.has(skillId))
    .sort((left, right) => left[0] - right[0]);
}

/** Refreshes the checked-in palette map so imports never require live API access. */
async function main() {
  const response = await fetch(API_URL);

  if (!response.ok) {
    throw new Error(`Guild Wars 2 API request failed (${response.status}).`);
  }

  const professions = await response.json();

  if (!Array.isArray(professions) || professions.length !== 9) {
    throw new Error('Guild Wars 2 API returned an incomplete profession list.');
  }

  const snapshotDate = new Date().toISOString().slice(0, 10);
  const sorted = professions.sort((left, right) => left.code - right.code);
  const entriesByProfession = sorted.map((profession) => paletteEntries(profession));
  // Entries present in every profession are emitted once so the snapshot does not repeat them nine times.
  const entryKey = ([paletteId, skillId]) => `${paletteId}:${skillId}`;
  const sharedKeys = new Set(
    entriesByProfession[0]
      .map(entryKey)
      .filter((key) => entriesByProfession.every((entries) => entries.some((entry) => entryKey(entry) === key)))
  );
  const lines = [
    '// Generated from the official Guild Wars 2 /v2/professions palette map.',
    `// Snapshot: ${snapshotDate}. Run scripts/data/update-build-template-data.mjs to refresh.`,
    '',
    'interface Gw2BuildTemplateProfessionData {',
    '  readonly paletteEntries: readonly (readonly [number, number])[];',
    '}',
    '',
    '/** Palette entries every profession shares are stored once and spread into each profession below. */',
    'const SHARED_PALETTE_ENTRIES: readonly (readonly [number, number])[] = ['
  ];

  for (const [paletteId, skillId] of entriesByProfession[0]) {
    if (sharedKeys.has(entryKey([paletteId, skillId]))) lines.push(`  [${paletteId}, ${skillId}],`);
  }

  lines.push(
    '];',
    '',
    '/** Resolves build-template profession and palette IDs without a runtime API call. */',
    'export const GW2_BUILD_TEMPLATE_PROFESSIONS: Readonly<',
    '  Record<number, Gw2BuildTemplateProfessionData>',
    '> = Object.freeze({'
  );

  sorted.forEach((profession, index) => {
    lines.push(
      `  ${profession.code}: {`,
      '    paletteEntries: Object.freeze<readonly (readonly [number, number])[]>([',
      '      ...SHARED_PALETTE_ENTRIES,'
    );
    for (const entry of entriesByProfession[index]) {
      if (!sharedKeys.has(entryKey(entry))) lines.push(`      [${entry[0]}, ${entry[1]}],`);
    }

    lines.push('    ]),', '  },');
  });

  lines.push('});', '');
  await writeFile(OUTPUT, lines.join('\n'), 'utf8');
  console.log(`Wrote ${OUTPUT}.`);
}

if (import.meta.main) await main();
