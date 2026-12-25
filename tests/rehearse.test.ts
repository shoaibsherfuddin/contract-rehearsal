import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.js";
import { differences } from "../src/diff.js";
import { play } from "../src/play.js";
import { rehearse, type Result } from "../src/rehearse.js";
import { responseCheck } from "../src/schema.js";
import { shrink } from "../src/shrink.js";
import type { Api, Config, Json, Workflow } from "../src/types.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const example = await loadConfig(`${root}example/rehearsal.json`);

function withChanges(...changes: string[]): Config {
  return { ...example, versions: { old: { start: ["node", "server.mjs"] }, new: { start: ["node", "server.mjs", ...changes] } } };
}

const only = (config: Config, workflow: Workflow): Config => ({ ...config, workflows: [workflow] });
const byName = (results: Result[], name: string) => results.find((r) => r.name.startsWith(name))!;

test("a new sort order makes bookkeeping skip and repeat orders, and every response is valid", async () => {
  const report = await rehearse(withChanges("newest-first"), "old", "new");
  const result = byName(report.results, "nightly");
  assert.equal(result.verdict, "changed");
  assert.deepEqual(result.differences.slice(0, 2), [
    "booked: missing 1, 2, 3, 4, 5, 6",
    "booked: extra 8, 9",
  ]);
  assert.deepEqual(report.invalid, []);
  assert.ok(report.responses > 40);
  for (const other of report.results) if (other !== result) assert.equal(other.verdict, "same");
});

test("the failing example shrinks to two orders on pages of one", async () => {
  const report = await rehearse(withChanges("newest-first"), "old", "new");
  const small = byName(report.results, "nightly").smallest!;
  const given = small.given as { orders: Json[]; pageSize: number };
  assert.equal(given.orders.length, 2);
  assert.equal(given.pageSize, 1);
  assert.deepEqual(small.first, { step: 2, differences: ["body.orders.0.id: 1 -> 2"] });
});

test("shrinking stays with examples that work in the old version and fail in the same way", async () => {
  const picky = (tooFew: (first: number) => boolean): Workflow => ({
    name: "picky",
    given: { orders: 5 },
    async run(api, { orders }) {
      for (let i = 0; i < orders; i++) await api.post("/orders", { customer: "Ana", cents: 1 });
      const first = (await api.get("/orders")).body.orders[0]?.id;
      if (orders < 3 && tooFew(first)) throw new Error("too few");
      return first;
    },
  });
  // With two orders, one version answers and the other one gives up. That is another problem.
  for (const oneVersion of [(first: number) => first === 1, (first: number) => first !== 1]) {
    const report = await rehearse(only(withChanges("newest-first"), picky(oneVersion)), "old", "new");
    assert.deepEqual(report.results[0]!.smallest!.given, { orders: 3 });
  }
});

test("shrinking stays with examples that the old version can handle", async () => {
  const strict: Workflow = {
    name: "strict",
    given: { orders: 5 },
    async run(api, { orders }) {
      for (let i = 0; i < orders; i++) await api.post("/orders", { customer: "Ana", cents: 1 });
      const first = (await api.get("/orders")).body.orders[0]?.id;
      // With fewer than three orders both versions give up, and with the same words.
      if (first !== 1 || orders < 3) throw new Error("no use");
      return first;
    },
  };
  const report = await rehearse(only(withChanges("newest-first"), strict), "old", "new");
  assert.deepEqual(report.results[0]!.smallest!.given, { orders: 3 });
});

// Only the version with "gift-note" sends that field, so a workflow can act out a fault of the new one.
const isNew = async (api: Api) => "gift_note" in (await api.post("/orders", { customer: "Ana", cents: 1 })).body;

test("shrinking stays with a difference of the same kind at the same place", async () => {
  const basket: Workflow = {
    name: "basket",
    given: { items: [5, 7, 9] },
    async run(api, { items }) {
      const faulty = await isNew(api);
      const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
      // The reported fault drops the last of three items. An empty basket has two other faults.
      const charged = faulty && items.length >= 3 ? sum(items.slice(0, -1)) : sum(items);
      if (faulty && !items.length) return { charged: null, fee: 1 };
      return { charged, fee: 0 };
    },
  };
  const report = await rehearse(only(withChanges("gift-note"), basket), "old", "new");
  const small = report.results[0]!.smallest!;
  assert.equal((small.given as { items: number[] }).items.length, 3);
  assert.deepEqual(small.differences, ["charged: 1 -> 0"]);
});

test("shrinking may move a difference to another position in a list", async () => {
  const rows: Workflow = {
    name: "rows",
    given: { ids: [1, 2, 3] },
    async run(api, { ids }) {
      const faulty = await isNew(api);
      return ids.map((id: number) => ({ paid: !(faulty && id === 3) }));
    },
  };
  const report = await rehearse(only(withChanges("gift-note"), rows), "old", "new");
  assert.deepEqual(report.results[0]!.smallest!.given, { ids: [3] });
});

test("the first difference is not a harmless new field", async () => {
  const report = await rehearse(withChanges("newest-first", "gift-note"), "old", "new");
  const { first } = byName(report.results, "nightly").smallest!;
  assert.deepEqual(first, { step: 2, differences: ["body.orders.0.id: 1 -> 2"] });
});

test("responses are checked against the most exact path, and unknown ones are reported", () => {
  const schema = (type: string) => ({ content: { "application/json": { schema: { type } } } });
  const check = responseCheck({
    paths: {
      "/a/{id}": { get: { responses: { "200": schema("integer") } } },
      "/a/me": { get: { responses: { "200": schema("string") } } },
    },
  });
  const ask = (path: string, body: Json, status = 200) => check({ method: "GET", path, status, body })?.message;
  assert.equal(ask("/a/me", "x"), undefined);
  assert.equal(ask("/a/7?b=1", 1), undefined);
  assert.equal(ask("/a/7", "x"), "body must be integer");
  assert.equal(ask("/a/7", 1, 500), "this response is not described");
  assert.equal(ask("/b", 1), "this path is not described");
});

test("an exact status wins over a range, and a range over the default", () => {
  const schema = (type: string) => ({ content: { "application/json": { schema: { type } } } });
  const check = responseCheck({
    paths: { "/a": { get: { responses: { "200": schema("integer"), "2XX": schema("string"), default: schema("boolean") } } } },
  });
  const ask = (status: number, body: Json) => check({ method: "GET", path: "/a", status, body })?.message;
  assert.equal(ask(200, 1), undefined);
  assert.equal(ask(201, "x"), undefined);
  assert.equal(ask(201, 1), "body must be string");
  assert.equal(ask(500, true), undefined);
  assert.equal(ask(500, "x"), "body must be boolean");
});

test("a new optional field breaks nobody, and is mentioned", async () => {
  const report = await rehearse(withChanges("gift-note"), "old", "new");
  assert.ok(report.results.every((r) => r.verdict === "same"));
  assert.deepEqual(report.added, ["gift_note"]);
  assert.deepEqual(report.invalid, []);
});

test("a consumer that insists on the exact fields is broken by a new one", async () => {
  const strict: Workflow = {
    name: "strict",
    given: { order: { customer: "Ana", cents: 100 } },
    run: async (api, { order }) => Object.keys((await api.post("/orders", order)).body).length,
  };
  const report = await rehearse(only(withChanges("gift-note"), strict), "old", "new");
  assert.equal(report.results[0]!.verdict, "changed");
});

test("a changed type is found by the schema too", async () => {
  const report = await rehearse(withChanges("cents-as-text"), "old", "new");
  assert.match(report.invalid[0]!, /^new: POST \/orders 201: .*cents must be integer/);
});

test("a consumer that never comes to an end is stopped and counts as changed", async () => {
  const waits: Workflow = {
    name: "waits for page two",
    given: { orders: 3 },
    async run(api, { orders }) {
      for (let i = 0; i < orders; i++) await api.post("/orders", { customer: "Ana", cents: 1 });
      while ((await api.get("/orders?limit=3")).body.orders.length < orders);
      return "done";
    },
  };
  const report = await rehearse(only(withChanges("smaller-pages"), waits), "old", "new");
  assert.equal(report.results[0]!.verdict, "changed");
  assert.match(report.results[0]!.differences[0]!, /gave up: more than 500 requests/);
});

test("a workflow that gives two answers for the same version is not judged", async () => {
  let turn = 0;
  const random: Workflow = { name: "random", given: null, run: async () => turn++ };
  const report = await rehearse(only(withChanges(), random), "old", "new");
  assert.equal(report.results[0]!.verdict, "unstable");
});

test("a workflow that already fails in the old version is not judged", async () => {
  const broken: Workflow = {
    name: "broken",
    given: null,
    run: async (api) => (await api.get("/nothing")).body.orders.length,
  };
  const report = await rehearse(only(withChanges("newest-first"), broken), "old", "new");
  assert.equal(report.results[0]!.verdict, "broken before");
});

test("a workflow that changes its own input does not disturb the next take", async () => {
  const eats: Workflow = { name: "eats", given: { left: [1, 2] }, run: async (_, given) => given.left.pop() ?? null };
  const report = await rehearse(only(withChanges(), eats), "old", "new");
  assert.equal(report.results[0]!.verdict, "same");
});

test("every take starts with a fresh server", async () => {
  const counts: Workflow = {
    name: "counts",
    given: null,
    async run(api) {
      await api.post("/orders", { customer: "Ana", cents: 1 });
      return (await api.get("/orders")).body.orders.length;
    },
  };
  for (let i = 0; i < 3; i++) {
    assert.equal((await play(example.versions["1"]!, example.folder, counts, null)).outcome, 1);
  }
});

test("a server that does not start is reported with what it printed", async () => {
  const start = ["node", "-e", "console.error('no disk'); process.exit(3)"];
  await assert.rejects(play({ start }, root, example.workflows[0]!, null), /no disk/);
  await assert.rejects(play({ start: ["no-such-program"] }, root, example.workflows[0]!, null), /no-such-program/);
});

test("differences name what is missing, extra, reordered and changed", () => {
  assert.deepEqual(differences([1, 2, 3], [2, 3]), ["missing 1"]);
  assert.deepEqual(differences([1, 2], [1, 2, 2]), ["extra 2"]);
  assert.deepEqual(differences([1, 2, 3], [3, 1, 2]), ["other order: 1, 2, 3 -> 3, 1, 2"]);
  assert.deepEqual(differences({ a: 1, b: [{ c: "x" }] }, { a: 2, b: [{ c: null }] }), ["a: 1 -> 2", 'b.0.c: "x" -> null']);
  assert.deepEqual(differences({ a: 1 }, {}), ["a: 1 -> nothing"]);
  assert.deepEqual(differences({}, { a: 1 }), ["a: nothing -> 1"]);
  assert.deepEqual(differences([{ a: 1 }], []), ['0: {"a":1} -> nothing']);
  assert.deepEqual(differences([1, 1], ["1", 1]), ['missing 1', 'extra "1"']);
  assert.deepEqual(differences({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }), []);
});

test("shrinking keeps the failure and ends when nothing can be left out", async () => {
  const fails = async (given: Json) => {
    const { list, size } = given as { list: number[]; size: number };
    return list.includes(7) && list.includes(3) && size >= 2;
  };
  const { given, replays } = await shrink({ list: [9, 3, 8, 1, 7, 7, 5, 2], size: 40 }, fails);
  assert.deepEqual(given, { list: [3, 7], size: 2 });
  assert.ok(replays < 80, String(replays));
});

function run(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((done) => {
    execFile("node", ["build/src/cli.js", ...args], { cwd: root }, (error, out, err) =>
      done({ code: error ? Number(error.code) : 0, out, err }),
    );
  });
}

test("the command exits with 1 for a change, 0 without one and 2 if it cannot tell", async () => {
  const folder = await mkdtemp(join(tmpdir(), "rehearsal-"));
  const write = async (name: string, start: string[], workflow: string) => {
    await writeFile(join(folder, `${name}.mjs`), `let turn = 0;\nexport const workflows = [{ name: "w", run: ${workflow} }];`);
    const server = (changes: string[]) => ({ start: ["node", `${root}example/server.mjs`, ...changes] });
    const versions = { 1: server([]), 2: server(start) };
    const file = join(folder, `${name}.json`);
    await writeFile(file, JSON.stringify({ versions, openapi: relative(folder, `${root}example/openapi.json`), workflows: `${name}.mjs` }));
    return [file, "--old", "1", "--new", "2"];
  };
  const makes = `async (api) => (await api.post("/orders", { customer: "Ana", cents: 1 })).status`;
  const invalid = await write("invalid", ["cents-as-text"], makes);
  const random = await write("random", [], "async () => turn++");
  const [changed, same, unknown, missing, none, wrong, unstable] = await Promise.all([
    run("example/rehearsal.json", "--old", "1", "--new", "2"),
    run("example/rehearsal.json", "--old", "1", "--new", "2-fixed"),
    run("example/rehearsal.json", "--old", "1", "--new", "9"),
    run("nothing.json", "--old", "1", "--new", "2"),
    run(),
    run(...invalid),
    run(...random),
  ]);
  await rm(folder, { recursive: true });
  assert.match(wrong.out, /same +w\n/);
  assert.equal(wrong.code, 1, "nobody notices, but the response is not what the schema says");
  assert.match(unstable.out, /UNSTABLE/);
  assert.equal(unstable.code, 2);
  assert.equal(changed.code, 1);
  assert.match(changed.out, /CHANGED +nightly bookkeeping/);
  assert.match(changed.out, /A schema check alone would have passed/);
  assert.equal(same.code, 0);
  assert.match(same.out, /gift_note/);
  for (const [result, text] of [[unknown, /no version 9/], [missing, /nothing.json/], [none, /usage/]] as const) {
    assert.equal(result.code, 2);
    assert.match(result.err, text);
  }
});

/** Runs the command on the bakery with one invented workflow. */
async function runBakery(oldChanges: string[], newChanges: string[], workflow: string, openapi?: Json) {
  const folder = await mkdtemp(join(tmpdir(), "rehearsal-"));
  const server = (changes: string[]) => ({ start: ["node", `${root}example/server.mjs`, ...changes] });
  const config = { versions: { 1: server(oldChanges), 2: server(newChanges) }, workflows: "w.mjs" };
  await writeFile(join(folder, "w.mjs"), `export const workflows = [{ name: "w", run: ${workflow} }];`);
  await writeFile(join(folder, "api.json"), JSON.stringify(openapi ?? null));
  await writeFile(join(folder, "c.json"), JSON.stringify(openapi ? { ...config, openapi: "api.json" } : config));
  const result = await run(join(folder, "c.json"), "--old", "1", "--new", "2");
  await rm(folder, { recursive: true });
  return result;
}

test("without an OpenAPI description the report says that no schema was checked", async () => {
  const lists = `async (api) => {
    await api.post("/orders", { customer: "Ana", cents: 1 });
    await api.post("/orders", { customer: "Ben", cents: 2 });
    return (await api.get("/orders")).body.orders.map((o) => o.id);
  }`;
  const { code, out } = await runBakery([], ["newest-first"], lists);
  assert.equal(code, 1);
  assert.match(out, /schema +not checked/);
  assert.doesNotMatch(out, /are valid|would have passed/);
});

test("an old schema problem is not new because the path has another id", async () => {
  const reads = `async (api) => {
    await api.post("/orders", { customer: "Ana", cents: 1 });
    await api.post("/orders", { customer: "Ben", cents: 1 });
    const listed = (await api.get("/orders")).body.orders;
    await api.get("/orders/" + listed[0].id); // The newest order comes first only in the new version.
    return 1;
  }`;
  const openapi = JSON.parse(await readFile(`${root}example/openapi.json`, "utf8"));
  const { code, out } = await runBakery(["cents-as-text"], ["cents-as-text", "newest-first"], reads, openapi);
  assert.match(out, /old: GET \/orders\/1 200: cents must be integer/);
  assert.match(out, /new: GET \/orders\/2 200: cents must be integer/);
  assert.equal(code, 0);
});

test("another status that is not described is a new problem", async () => {
  const cancels = `async (api) => {
    await api.post("/orders", { customer: "Ana", cents: 1 });
    await api.post("/orders/1/cancel");
    await api.post("/orders/1/cancel");
    return 1;
  }`;
  const openapi = JSON.parse(await readFile(`${root}example/openapi.json`, "utf8"));
  openapi.paths["/orders/{id}/cancel"].post.responses = {};
  const { code, out } = await runBakery([], ["cancel-once"], cancels, openapi);
  assert.match(out, /new: POST \/orders\/1\/cancel 409: this response is not described/);
  assert.equal(code, 1);
});

test("nothing keeps running afterwards", async () => {
  const ports: number[] = [];
  const spy: Workflow = {
    name: "spy",
    given: null,
    async run(api) {
      ports.push(Number(new URL((api as unknown as { base: string }).base).port));
      return 1;
    },
  };
  await rehearse(only(withChanges(), spy), "old", "new");
  assert.equal(ports.length, 3);
  for (const port of ports) {
    await new Promise<void>((done, fail) => {
      const free = createServer().once("error", fail);
      free.listen(port, "127.0.0.1", () => free.close(() => done()));
    });
  }
});
