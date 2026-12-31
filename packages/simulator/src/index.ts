/** Public JSON results stay independent of internal engine types and site presentation. */
import { isRecord } from '../../../js/kernel/core/objects.js';
import { SimulationInputError } from './errors.js';

export { SimulationInputError, type SimulationErrorCode } from './errors.js';

export type ProfessionId =
  'elementalist' | 'engineer' | 'guardian' | 'mesmer' | 'necromancer' | 'ranger' | 'revenant' | 'thief' | 'warrior';

// Literal imports let bundlers split professions and keep user input out of module paths.
const loaders = {
  elementalist: () => import('../../../js/games/gw2/professions/elementalist/combat.js'),
  engineer: () => import('../../../js/games/gw2/professions/engineer/combat.js'),
  guardian: () => import('../../../js/games/gw2/professions/guardian/combat.js'),
  mesmer: () => import('../../../js/games/gw2/professions/mesmer/combat.js'),
  necromancer: () => import('../../../js/games/gw2/professions/necromancer/combat.js'),
  ranger: () => import('../../../js/games/gw2/professions/ranger/combat.js'),
  revenant: () => import('../../../js/games/gw2/professions/revenant/combat.js'),
  thief: () => import('../../../js/games/gw2/professions/thief/combat.js'),
  warrior: () => import('../../../js/games/gw2/professions/warrior/combat.js')
} satisfies Record<ProfessionId, () => Promise<import('./run.js').SimulationModule>>;

function isProfession(value: string): value is ProfessionId {
  return Object.hasOwn(loaders, value);
}

export interface SimulationWarning {
  readonly message: string;
  readonly atSeconds?: number;
  readonly rotationIndex?: number;
  readonly activationId?: string;
  readonly cancelsCast?: true;
}

interface Totals {
  readonly version: string;
  readonly profession: ProfessionId;
  readonly seed: number;
  readonly dps: number;
  readonly totalDamage: number;
  readonly strikeDamage: number;
  readonly conditionDamage: number;
  readonly dpsStartSeconds: number;
  readonly dpsWindowSeconds: number;
  readonly warnings: readonly SimulationWarning[];
}

export interface SimulationScore extends Totals {
  readonly output: 'score';
}

export interface SimulationReport extends Totals {
  readonly output: 'report';
  readonly rotationApm: number | null;
  readonly steps: readonly {
    readonly rotationCommandIndex: number;
    readonly skillName: string;
    readonly skillId: number | string | null;
    readonly startMs: number;
    readonly endMs: number;
    readonly interrupted: boolean;
    readonly invalidReason: string | null;
  }[];
  readonly breakdown: readonly {
    readonly name: string;
    readonly skillId: number | string | null;
    readonly sourceSkill: string;
    readonly damage: number;
    readonly strikeDamage: number;
    readonly conditionDamage: number;
    readonly hits: number;
  }[];
}

/** Run a parsed Build + rotation export. Request a report for a timeline and per-source damage. */
export function simulate(saved: unknown, options?: { output?: 'score' }): Promise<SimulationScore>;

export function simulate(saved: unknown, options: { output: 'report' }): Promise<SimulationReport>;

export function simulate(
  saved: unknown,
  options: { output?: 'score' | 'report' }
): Promise<SimulationScore | SimulationReport>;

export async function simulate(saved: unknown, options: unknown = {}): Promise<SimulationScore | SimulationReport> {
  if (!isRecord(saved) || typeof saved.profession !== 'string')
    throw new SimulationInputError('invalid-build', 'Expected a Build + rotation export with a profession.');

  const id = saved.profession;

  if (!isProfession(id)) throw new SimulationInputError('unsupported-profession', 'Unknown profession: ' + id);

  if (!isRecord(options)) throw new SimulationInputError('invalid-output', 'Expected simulation options.');

  const { output = 'score' } = options;

  if (output !== 'score' && output !== 'report')
    throw new SimulationInputError('invalid-output', 'Expected score or report.');

  const [{ run }, binding] = await Promise.all([import('./run.js'), loaders[id]()]);
  return run(binding, id, saved, output);
}
