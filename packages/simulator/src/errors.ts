/** Caller mistakes are distinguishable from engine failures without matching error text. */
export type SimulationErrorCode =
  'invalid-build' | 'unsupported-profession' | 'invalid-rotation' | 'invalid-timing' | 'invalid-output';

export class SimulationInputError extends TypeError {
  readonly code: SimulationErrorCode;
  readonly rotationIndex?: number;

  constructor(code: SimulationErrorCode, message: string, rotationIndex?: number) {
    super(message);
    this.name = 'SimulationInputError';
    this.code = code;

    if (rotationIndex !== undefined) this.rotationIndex = rotationIndex;
  }
}
