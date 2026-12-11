/**
 * Draws the authored rotation as a shareable PNG: one labelled group per weapon-set stay, each timeline line as a row
 * of skill icons with their combat-clock cast times. Editing controls, proc overlays, and idle markers stay out.
 */
import { gw2BackupIconUrl } from '#gw2/app/page/icon-fallback.js';
import { timelineCommandRows, timelineEntryDisplay } from '#gw2/app/rotation/timeline/entries.js';
import { timelineWeaponRowGroups } from '#gw2/app/rotation/timeline/model.js';
import { PLACEHOLDER_ICON } from '#gw2/app/shared/placeholder-icon.js';
import { formatTimelineTime, resultCombatReferenceMs } from '#gw2/app/shared/result-clock.js';
import type { ProfessionAppState } from '#gw2/app/types.js';
import type { Gw2CanonicalBuild } from '#gw2/platform/builds/types.js';
import type { Gw2SimulationResult, SimulationStep } from '#gw2/platform/results/types.js';

export interface RotationImageEntry {
  readonly icon: string;
  /** Empty when the command did not run, or when no current result exists. */
  readonly time: string;
  readonly invalid: boolean;
}

export interface RotationImageGroup {
  readonly label: string;
  readonly weapons: string;
  readonly lines: readonly (readonly RotationImageEntry[])[];
}

export interface RotationImageModel {
  readonly title: string;
  readonly subtitle: string;
  readonly groups: readonly RotationImageGroup[];
}

/** Projects the rotation through the timeline's own line and icon rules so the image matches the builder. */
export function rotationImageModel(
  app: ProfessionAppState,
  build: Gw2CanonicalBuild,
  results: Gw2SimulationResult | null | undefined,
  title: string
): RotationImageModel {
  const steps = new Map<number, SimulationStep>(
    (results?.steps ?? [])
      .filter((step) => step.rotationCommandIndex >= 0)
      .map((step) => [step.rotationCommandIndex, step])
  );
  const referenceMs = resultCombatReferenceMs(results);
  const groups = timelineWeaponRowGroups(timelineCommandRows(app, build, steps)).flatMap((group) => {
    const lines = group.rows
      .map((row) =>
        row.skills.map(({ entry, index }) => {
          const step = steps.get(index);
          const invalid = Boolean(step?.invalid);
          return {
            icon: timelineEntryDisplay(app, build, entry, index, step).icon,
            time: step && !invalid ? formatTimelineTime(step.start, referenceMs, 2) : '',
            invalid
          };
        })
      )
      .filter((line) => line.length);
    const weapons = (group.weaponSet === 1 ? build.weapons : build.alternateWeapons).filter(Boolean).join('/');
    return lines.length ? [{ label: `W${group.weaponSet}`, weapons: weapons || 'Unequipped', lines }] : [];
  });
  const specialization = app.adapter.eliteSpecialization(build);
  const dps = results ? `${Math.round(Number(results.dps || 0)).toLocaleString()} DPS` : '';
  return {
    title,
    subtitle: [specialization === 'Core' ? `Core ${app.adapter.name}` : specialization, dps]
      .filter(Boolean)
      .join(' · '),
    groups
  };
}

/** Splits a long timeline line into rows of at most `width` icons so the image stays readable when shared. */
export function wrapRotationImageLine<T>(entries: readonly T[], width: number): T[][] {
  const rows: T[][] = [];
  for (let start = 0; start < entries.length; start += width) rows.push(entries.slice(start, start + width));
  return rows;
}

const SCALE = 2;
const PADDING = 16;
const ICON_SIZE = 40;
const ICON_GAP = 6;
const CELL_WIDTH = ICON_SIZE + ICON_GAP;
const TIME_HEIGHT = 14;
const ROW_HEIGHT = ICON_SIZE + TIME_HEIGHT + 6;
const LABEL_WIDTH = 104;
const ICONS_PER_ROW = 20;
const HEADER_HEIGHT = 58;
const GROUP_PADDING = 8;
const MIN_WIDTH = 360;
const FONT = "'Segoe UI', system-ui, sans-serif";
// Fixed equivalents of the page theme; canvas color parsing need not support the page's oklch values.
const COLORS = {
  background: '#1c1c21',
  divider: '#3a3a4a',
  text: '#d8d8e0',
  textDim: '#a3a3b3',
  textBright: '#f0f0ff',
  iconBorder: '#9d7bd0',
  invalid: '#ff6b73'
};

function loadImage(source: string): Promise<HTMLImageElement> {
  const image = new Image();
  // Both icon hosts allow anonymous CORS; without it, drawing a remote icon would block reading the canvas back.
  image.crossOrigin = 'anonymous';
  image.src = source;
  return image.decode().then(() => image);
}

/** Loads an icon through the page's fallback order: render CDN, backup host, then the local placeholder. */
async function loadIcon(source: string): Promise<HTMLImageElement | null> {
  for (const candidate of [source, gw2BackupIconUrl(source), PLACEHOLDER_ICON]) {
    if (!candidate) continue;

    try {
      return await loadImage(candidate);
    } catch {
      // Try the next source.
    }
  }

  return null;
}

function truncateText(context: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (context.measureText(text).width <= maxWidth) return text;

  let end = text.length;
  while (end > 0 && context.measureText(`${text.slice(0, end)}…`).width > maxWidth) end -= 1;
  return `${text.slice(0, end)}…`;
}

function roundedRect(context: CanvasRenderingContext2D, x: number, y: number, size: number, radius: number): void {
  context.beginPath();
  context.roundRect(x, y, size, size, radius);
}

/** Renders the model to a PNG blob at double resolution so icons and text stay sharp on high-density displays. */
export async function renderRotationImage(model: RotationImageModel, accent: string): Promise<Blob> {
  const groups = model.groups.map((group) => ({
    ...group,
    rows: group.lines.flatMap((line) => wrapRotationImageLine(line, ICONS_PER_ROW))
  }));
  const icons = new Map<string, HTMLImageElement | null>();
  const sources = [...new Set(groups.flatMap((group) => group.rows.flat().map((entry) => entry.icon)))];
  await Promise.all(sources.map(async (source) => icons.set(source, await loadIcon(source))));

  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');

  if (!context) throw new Error('Canvas rendering is unavailable.');

  context.font = `600 16px ${FONT}`;
  const titleWidth = context.measureText(model.title).width;
  const widestRow = Math.max(0, ...groups.flatMap((group) => group.rows.map((row) => row.length)));
  const width = Math.ceil(
    Math.max(MIN_WIDTH, titleWidth + PADDING * 2, PADDING * 2 + LABEL_WIDTH + widestRow * CELL_WIDTH - ICON_GAP)
  );
  const height =
    HEADER_HEIGHT +
    groups.reduce((total, group) => total + group.rows.length * ROW_HEIGHT + GROUP_PADDING * 2, 0) +
    PADDING;
  canvas.width = width * SCALE;
  canvas.height = height * SCALE;
  context.scale(SCALE, SCALE);
  context.textBaseline = 'alphabetic';

  context.fillStyle = COLORS.background;
  context.fillRect(0, 0, width, height);

  context.fillStyle = COLORS.textBright;
  context.font = `600 16px ${FONT}`;
  context.fillText(model.title, PADDING, PADDING + 16);
  context.fillStyle = COLORS.textDim;
  context.font = `12px ${FONT}`;
  context.fillText(model.subtitle, PADDING, PADDING + 34);
  context.fillStyle = accent;
  context.fillRect(PADDING, HEADER_HEIGHT - 4, width - PADDING * 2, 2);

  let y = HEADER_HEIGHT;
  groups.forEach((group, groupIndex) => {
    if (groupIndex > 0) {
      context.fillStyle = COLORS.divider;
      context.fillRect(PADDING, y, width - PADDING * 2, 1);
    }

    const top = y + GROUP_PADDING;
    context.textAlign = 'left';
    context.fillStyle = accent;
    context.font = `700 13px ${FONT}`;
    context.fillText(group.label, PADDING, top + 16);
    context.fillStyle = COLORS.textDim;
    context.font = `11px ${FONT}`;
    context.fillText(truncateText(context, group.weapons, LABEL_WIDTH - 8), PADDING, top + 31);

    group.rows.forEach((row, rowIndex) => {
      const rowTop = top + rowIndex * ROW_HEIGHT;
      row.forEach((entry, column) => {
        const x = PADDING + LABEL_WIDTH + column * CELL_WIDTH;
        const icon = icons.get(entry.icon);
        context.save();
        context.globalAlpha = entry.invalid ? 0.35 : 1;
        roundedRect(context, x, rowTop, ICON_SIZE, 4);
        context.clip();

        if (icon) context.drawImage(icon, x, rowTop, ICON_SIZE, ICON_SIZE);

        context.restore();
        roundedRect(context, x + 1, rowTop + 1, ICON_SIZE - 2, 4);
        context.lineWidth = 2;
        context.strokeStyle = entry.invalid ? COLORS.invalid : COLORS.iconBorder;
        context.stroke();

        context.textAlign = 'center';

        if (entry.invalid) {
          context.fillStyle = COLORS.invalid;
          context.font = `700 18px ${FONT}`;
          context.fillText('✕', x + ICON_SIZE / 2, rowTop + ICON_SIZE / 2 + 6);
        }

        if (entry.time) {
          context.fillStyle = COLORS.text;
          context.font = `10px ${FONT}`;
          context.fillText(entry.time, x + ICON_SIZE / 2, rowTop + ICON_SIZE + 12);
        }
      });
    });

    y += group.rows.length * ROW_HEIGHT + GROUP_PADDING * 2;
  });

  return new Promise<Blob>((resolve, reject) => {
    try {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('The image could not be encoded.'))),
        'image/png'
      );
    } catch (cause) {
      reject(cause instanceof Error ? cause : new Error(String(cause)));
    }
  });
}
