import { compareValues, differences } from "./diff.js";
import { play } from "./play.js";
import { responseCheck } from "./schema.js";
import { shrink } from "./shrink.js";
import type { Config, Json, Step, Take, Workflow } from "./types.js";

export interface Smallest {
  given: Json;
  replays: number;
  /** What the consumer ends up with, for this small example. */
  differences: string[];
  steps: Step[];
  /** The first response that is different, as an index into `steps`. */
  first?: { step: number; differences: string[] };
}

export interface Result {
  name: string;
  /** "unstable" and "broken before" mean that the old version gives nothing to compare with. */
  verdict: "same" | "changed" | "unstable" | "broken before";
  differences: string[];
  smallest?: Smallest;
}

export interface Report {
  results: Result[];
  /** Whether the config names an OpenAPI description. Without one, no schema is checked. */
  checked: boolean;
  /** Responses that break the OpenAPI description. */
  invalid: string[];
  /** Whether the new version has a schema problem that the old one does not have. */
  broken: boolean;
  /** How many responses were seen, and checked if `checked`. */
  responses: number;
  /** Names of fields that only the new version sends. */
  added: string[];
}

function compare(before: Take, after: Take): string[] {
  if (after.error !== undefined) return [`${JSON.stringify(before.outcome)} -> gave up: ${after.error}`];
  return differences(before.outcome, after.outcome);
}

const kinds = (before: Take, after: Take) => compareValues(before.outcome, after.outcome).flatMap((d) => d.kinds);

function firstDifference(before: Step[], after: Step[]): Smallest["first"] {
  for (const ignoreAdded of [true, false]) {
    for (const [step, a] of before.entries()) {
      const b = after[step];
      if (!b || a.method !== b.method || a.path !== b.path) break; // From here on they do different things.
      const found = differences({ status: a.status, body: a.body }, { status: b.status, body: b.body }, ignoreAdded);
      if (found.length) return { step, differences: found };
    }
  }
  return undefined;
}

function fieldNames(value: Json, names: Set<string>): void {
  if (typeof value !== "object" || value === null) return;
  for (const [key, item] of Object.entries(value)) {
    if (!Array.isArray(value)) names.add(key);
    fieldNames(item, names);
  }
}

export async function rehearse(config: Config, oldName: string, newName: string): Promise<Report> {
  const [before, after] = [oldName, newName].map((name) => {
    const version = Object.hasOwn(config.versions, name) ? config.versions[name] : undefined;
    if (!version) throw new Error(`there is no version ${name}`);
    return version;
  }) as [{ start: string[] }, { start: string[] }];
  const take = (version: { start: string[] }, workflow: Workflow, given: Json) =>
    play(version, config.folder, workflow, given);

  const check = config.openapi === undefined ? undefined : responseCheck(config.openapi);
  const invalid = new Set<string>();
  const problems = { old: new Set<string>(), new: new Set<string>() };
  const fields = { old: new Set<string>(), new: new Set<string>() };
  let responses = 0;
  const results: Result[] = [];

  for (const workflow of config.workflows) {
    const [one, two, other] = await Promise.all([
      take(before, workflow, workflow.given),
      take(before, workflow, workflow.given),
      take(after, workflow, workflow.given),
    ]);
    for (const [side, { steps }] of [["old", one], ["old", two], ["new", other]] as const) {
      for (const step of steps) {
        responses++;
        fieldNames(step.body, fields[side]);
        const problem = check?.(step);
        if (!problem) continue;
        problems[side].add(problem.key);
        invalid.add(`${side}: ${step.method} ${step.path.split("?")[0]} ${step.status}: ${problem.message}`);
      }
    }

    const name = workflow.name;
    if (one.error !== undefined || two.error !== undefined) {
      results.push({ name, verdict: "broken before", differences: [(one.error ?? two.error)!] });
      continue;
    }
    const wobble = differences(one.outcome, two.outcome);
    if (wobble.length) {
      results.push({ name, verdict: "unstable", differences: wobble });
      continue;
    }
    const found = compare(one, other);
    if (!found.length) {
      results.push({ name, verdict: "same", differences: [] });
      continue;
    }

    let last: [Take, Take] = [one, other];
    const reported = new Set(kinds(one, other));
    const { given, replays } = await shrink(workflow.given, async (candidate) => {
      const [a, b] = await Promise.all([take(before, workflow, candidate), take(after, workflow, candidate)]);
      // The old version must still work, and the new one must fail in the same way: give up with the same
      // error, or again have a reported kind of difference at a reported place.
      const fails =
        a.error === undefined &&
        b.error === other.error &&
        (b.error !== undefined || kinds(a, b).some((kind) => reported.has(kind)));
      if (fails) last = [a, b];
      return fails;
    });
    const first = firstDifference(last[0].steps, last[1].steps);
    results.push({
      name,
      verdict: "changed",
      differences: found,
      smallest: { given, replays, differences: compare(...last), steps: last[0].steps, ...(first ? { first } : {}) },
    });
  }
  const added = [...fields.new].filter((f) => !fields.old.has(f)).sort();
  const broken = [...problems.new].some((key) => !problems.old.has(key));
  return { results, checked: check !== undefined, invalid: [...invalid], broken, responses, added };
}
