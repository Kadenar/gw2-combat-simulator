/**
 * Copies trusted internal simulation packets and reports by direct traversal to avoid native serialization per packet.
 * Run scripts/analysis/benchmark-clone.mjs to reproduce the comparison. See docs/audits/CLONE-PERFORMANCE.md for
 * input restrictions and result comparisons. The 2026-10-22 Node 24 benchmark reduced simulation time by about 12%
 * across 18 presets. All 151 audited presets produced equal detailed and score results.
 */

/**
 * Accepts primitive data, plain objects with ordinary or null prototypes, and dense ordinary arrays.
 * Enumerable properties must be data properties. Inputs must not contain symbol keys, own `__proto__` keys, extra
 * array properties, functions, symbols, or non-plain objects. Copies preserve shared references and cycles.
 *
 * Use `structuredClone` on the whole graph for unsupported shapes. Sparse arrays, own `__proto__` keys, and aliases
 * crossing a Map, Set, or other native-cloned object boundary have different semantics. Validate payload shapes in
 * the benchmark audit rather than traversing every packet twice. Repeat the audit when adding new payload shapes.
 */
export function cloneData<T>(value: T): T {
  if (typeof value !== 'object' || value === null)
    return typeof value === 'function' || typeof value === 'symbol' ? structuredClone(value) : value;

  const prototype = Object.getPrototypeOf(value);

  // Most simulation packets are flat plain objects; copy them directly without allocating a cycle/alias map.
  if (prototype === Object.prototype || prototype === null) {
    const source = value as Record<string, unknown>;
    const object: Record<string, unknown> = {};
    const keys = Object.keys(source);
    let copies: Map<object, unknown> | null = null;

    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index]!;
      const entry = source[key];

      if (typeof entry !== 'object' || entry === null) {
        object[key] = typeof entry === 'function' || typeof entry === 'symbol' ? structuredClone(entry) : entry;
      } else {
        if (copies === null) {
          copies = new Map();
          copies.set(value, object);
        }

        object[key] = copy(entry, copies);
      }
    }

    return object as T;
  }

  return copy(value, new Map()) as T;
}

/** Recursive graph copier with a non-null alias map so nested reports stay monomorphic. */
function copy(value: object, copies: Map<object, unknown>): unknown {
  const existing = copies.get(value);

  if (existing !== undefined) return existing;

  const prototype = Object.getPrototypeOf(value);

  if (prototype === Object.prototype || prototype === null) {
    const source = value as Record<string, unknown>;
    const object: Record<string, unknown> = {};
    copies.set(value, object);
    const keys = Object.keys(source);

    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index]!;
      const entry = source[key];
      object[key] =
        typeof entry !== 'object' || entry === null
          ? typeof entry === 'function' || typeof entry === 'symbol'
            ? structuredClone(entry)
            : entry
          : copy(entry, copies);
    }

    return object;
  }

  if (prototype === Array.prototype) {
    const source = value as readonly unknown[];
    const length = source.length;
    const array: unknown[] = new Array(length);
    copies.set(value, array);

    for (let index = 0; index < length; index += 1) {
      const item = source[index];
      array[index] =
        typeof item !== 'object' || item === null
          ? typeof item === 'function' || typeof item === 'symbol'
            ? structuredClone(item)
            : item
          : copy(item, copies);
    }

    return array;
  }

  const special = structuredClone(value);
  copies.set(value, special);
  return special;
}
