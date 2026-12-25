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

/** The differences in words, one per place. With `ignoreAdded`, new fields of objects are fine. */
export function differences(a: Json | undefined, b: Json | undefined, ignoreAdded = false, at = ""): string[] {
  const say = (what: string) => [at ? `${at}: ${what}` : what];
  const inside = (key: string | number) => (at ? `${at}.${key}` : String(key));
  if (isList(a) && isList(b)) {
    const missing = surplus(a, b);
    const extra = surplus(b, a);
    if (missing.length || extra.length) {
      return [
        ...(missing.length ? say(`missing ${missing.join(", ")}`) : []),
        ...(extra.length ? say(`extra ${extra.join(", ")}`) : []),
      ];
    }
    const [before, after] = [a.map(text).join(", "), b.map(text).join(", ")];
    return before === after ? [] : say(`other order: ${before} -> ${after}`);
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return Array.from({ length: Math.max(a.length, b.length) }).flatMap((_, i) =>
      differences(a[i], b[i], ignoreAdded, inside(i)),
    );
  }
  if (isObject(a) && isObject(b)) {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) =>
      ignoreAdded && !Object.hasOwn(a, key) ? [] : differences(a[key], b[key], ignoreAdded, inside(key)),
    );
  }
  return text(a) === text(b) ? [] : say(`${text(a)} -> ${text(b)}`);
}
