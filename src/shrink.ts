import type { Json } from "./types.js";

const MOST_REPLAYS = 200;

/** Simpler versions of a value, the boldest first. The fields of objects stay. */
function* simpler(value: Json): Generator<Json> {
  if (Array.isArray(value)) {
    for (let size = value.length; size >= 1; size = Math.floor(size / 2)) {
      for (let i = 0; i < value.length; i += size) yield [...value.slice(0, i), ...value.slice(i + size)];
    }
    for (const [i, item] of value.entries()) for (const s of simpler(item)) yield value.with(i, s);
  } else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) for (const s of simpler(item)) yield { ...value, [key]: s };
  } else if (typeof value === "number") {
    const smaller = [0, 1, Math.trunc(value / 2), value - Math.sign(value)];
    yield* new Set(smaller.filter((n) => Math.abs(n) < Math.abs(value)));
  } else if (typeof value === "string" && value) {
    yield* new Set(["", value.slice(0, 1), value.slice(0, value.length >> 1)].filter((s) => s !== value));
  }
}

/**
 * Makes `given` simpler as long as `fails` stays true. The result cannot be made simpler by one more
 * step, unless the limit was reached. A smaller example of another shape may still exist.
 */
export async function shrink(
  given: Json,
  fails: (given: Json) => Promise<boolean>,
): Promise<{ given: Json; replays: number }> {
  const tried = new Set([JSON.stringify(given)]);
  let replays = 0;
  for (let again = true; again; ) {
    again = false;
    for (const candidate of simpler(given)) {
      const key = JSON.stringify(candidate);
      if (tried.has(key)) continue;
      if (replays >= MOST_REPLAYS) return { given, replays };
      tried.add(key);
      replays++;
      if (await fails(candidate)) {
        given = candidate;
        again = true;
        break;
      }
    }
  }
  return { given, replays };
}
