/** Decode the binary fields without filtering the editor's selections against a simulator catalog. */
export { GW2_BUILD_TEMPLATE_PROFESSIONS } from './palette-data.js';
const BUILD_TEMPLATE_HEADER = 0x0d;
const FIXED_LENGTH = 44;

export interface DecodedGw2BuildTemplateSpecialization {
  readonly id: number;
  readonly traits: string;
}

export interface DecodedGw2BuildTemplate {
  readonly professionCode: number;
  readonly specializations: readonly DecodedGw2BuildTemplateSpecialization[];
  readonly skillPaletteIds: readonly number[];
  readonly weaponTypeIds: readonly number[];
  readonly skillOverrides: readonly number[];
}

function uint16(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function traits(byte: number): string {
  return [0, 2, 4].map((shift) => (byte >> shift) & 0x03).join('-');
}

/** Decodes the stable binary contract behind a GW2 `[&...=]` build chat link. */
export function decodeGw2BuildTemplate(chatCode: string): DecodedGw2BuildTemplate {
  const match = /^\[&([A-Za-z0-9+/]+={0,2})\]$/.exec(chatCode.trim());

  if (!match) {
    throw new Error('Build template must be a Guild Wars 2 [&...=] chat code.');
  }

  let bytes: Uint8Array;
  try {
    const binary = atob(match[1]);
    bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    throw new Error('Build template contains invalid base64 data.');
  }

  if (bytes.length < FIXED_LENGTH) {
    throw new Error('Build template is shorter than the GW2 fixed layout.');
  }

  if (bytes[0] !== BUILD_TEMPLATE_HEADER) {
    throw new Error('Chat code is not a GW2 build template.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const specializations = [0, 1, 2].map((index) => {
    const offset = 2 + index * 2;
    return Object.freeze({ id: bytes[offset], traits: traits(bytes[offset + 1]) });
  });
  const skillPaletteIds = Array.from({ length: 10 }, (_, index) => uint16(view, 8 + index * 2));
  let offset = FIXED_LENGTH;
  const weaponTypeIds: number[] = [];
  const skillOverrides: number[] = [];

  if (offset < bytes.length) {
    const weaponCount = bytes[offset];
    offset += 1;
    const weaponEnd = offset + weaponCount * 2;

    if (weaponEnd > bytes.length) {
      throw new Error('Build template has a truncated weapon array.');
    }

    for (; offset < weaponEnd; offset += 2) {
      weaponTypeIds.push(uint16(view, offset));
    }

    if (offset >= bytes.length) {
      throw new Error('Build template is missing its skill-override count.');
    }

    const overrideCount = bytes[offset];
    offset += 1;
    const overrideEnd = offset + overrideCount * 4;

    if (overrideEnd !== bytes.length) {
      throw new Error('Build template has a malformed skill-override array.');
    }

    for (; offset < overrideEnd; offset += 4) {
      skillOverrides.push(view.getUint32(offset, true));
    }
  }

  return Object.freeze({
    professionCode: bytes[1],
    specializations: Object.freeze(specializations),
    skillPaletteIds: Object.freeze(skillPaletteIds),
    weaponTypeIds: Object.freeze(weaponTypeIds),
    skillOverrides: Object.freeze(skillOverrides)
  });
}
