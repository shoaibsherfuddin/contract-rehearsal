import type { Json } from "./types.js";

const text = (value: Json | undefined) => (value === undefined ? "nothing" : JSON.stringify(value));
const isObject = (value: Json | undefined): value is { [key: string]: Json } =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isList = (value: Json | undefined): value is (string | number | boolean | null)[] =>
  Array.isArray(value) && value.length > 0 && value.every((v) => typeof v !== "object" || v === null);

/** What is in `a` more often than in `b`. */
function surplus(a: Json[], b: Json[]): string[] {
  const left = b.map(text);
  const found = a.map(text).filter((v) => {
    const i = left.indexOf(v);
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
  return found.sort((x, y) => Number(x) - Number(y) || (x < y ? -1 : x > y ? 1 : 0));
}

const typeOf = (value: Json | undefined) =>
  value === undefined ? "missing" : value === null ? "null" : Array.isArray(value) ? "list" : typeof value;

export interface Difference {
  text: string;
  /** Where it is, without list positions, and the type of the old and of the new value. */
  kinds: string[];
}

/** One difference per place. With `ignoreAdded`, new fields of objects are fine. */
export function compareValues(
  a: Json | undefined,
  b: Json | undefined,
  ignoreAdded = false,
  at: (string | number)[] = [],
): Difference[] {
  const place = at.map((key) => (typeof key === "number" ? null : key));
  const kind = (x: Json | undefined, y: Json | undefined, where = place) => JSON.stringify([where, typeOf(x), typeOf(y)]);
  const say = (what: string, kinds: string[]) => [{ text: at.length ? `${at.join(".")}: ${what}` : what, kinds }];
  if (isList(a) && isList(b)) {
    const missing = surplus(a, b);
    const extra = surplus(b, a);
    const items = [...place, null];
    if (missing.length || extra.length) {
      const kinds = (values: string[], side: (v: Json) => string) => values.map((v) => side(JSON.parse(v)));
      return [
        ...(missing.length
          ? say(`missing ${missing.join(", ")}`, kinds(missing, (v) => kind(v, undefined, items)))
          : []),
        ...(extra.length ? say(`extra ${extra.join(", ")}`, kinds(extra, (v) => kind(undefined, v, items))) : []),
      ];
    }
    const [before, after] = [a.map(text).join(", "), b.map(text).join(", ")];
    return before === after ? [] : say(`other order: ${before} -> ${after}`, [kind(a, b)]);
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return Array.from({ length: Math.max(a.length, b.length) }).flatMap((_, i) =>
      compareValues(a[i], b[i], ignoreAdded, [...at, i]),
    );
  }
  if (isObject(a) && isObject(b)) {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) =>
      ignoreAdded && !Object.hasOwn(a, key) ? [] : compareValues(a[key], b[key], ignoreAdded, [...at, key]),
    );
  }
  return text(a) === text(b) ? [] : say(`${text(a)} -> ${text(b)}`, [kind(a, b)]);
}

/** The differences in words. */
export const differences = (a: Json | undefined, b: Json | undefined, ignoreAdded = false): string[] =>
  compareValues(a, b, ignoreAdded).map((d) => d.text);
