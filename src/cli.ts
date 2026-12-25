#!/usr/bin/env node
import { parseArgs } from "node:util";
import { loadConfig } from "./config.js";
import { rehearse, type Report } from "./rehearse.js";

const USAGE = "usage: contract-rehearsal CONFIG --old VERSION --new VERSION";
const LABEL = { same: "same", changed: "CHANGED", unstable: "UNSTABLE", "broken before": "BROKEN" };

function print(report: Report): void {
  const say = (line = "") => console.log(line);
  for (const { name, verdict, differences, smallest } of report.results) {
    say(`${LABEL[verdict].padEnd(9)} ${name}`);
    if (verdict === "unstable") say("          two runs against the old version already differ:");
    if (verdict === "broken before") say("          it already fails with the old version:");
    for (const d of differences) say(`          ${d}`);
    if (!smallest) continue;
    say(`\n          Smallest example found (${smallest.replays} replays):`);
    say(`          given ${JSON.stringify(smallest.given)}`);
    const end = smallest.first ? smallest.first.step + 1 : smallest.steps.length;
    for (const [i, step] of smallest.steps.slice(0, end).entries()) {
      say(`          ${i + 1}. ${step.method} ${step.path}${step.sent === undefined ? "" : ` ${JSON.stringify(step.sent)}`}`);
    }
    for (const d of smallest.first?.differences ?? []) say(`               ${d}`);
    say(`          In the end: ${smallest.differences.join("; ")}\n`);
  }
  say();
  for (const problem of report.invalid) say(`schema    ${problem}`);
  if (!report.invalid.length) say(`schema    all ${report.responses} responses are valid`);
  if (report.added.length) say(`new field ${report.added.join(", ")}`);
  if (!report.invalid.length && report.results.some((r) => r.verdict === "changed")) {
    say("\nA schema check alone would have passed.");
  }
}

async function main(): Promise<number> {
  let options;
  try {
    options = parseArgs({ allowPositionals: true, options: { old: { type: "string" }, new: { type: "string" } } });
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${USAGE}`);
  }
  const { positionals, values } = options;
  if (positionals.length !== 1 || !values.old || !values.new) throw new Error(USAGE);
  const report = await rehearse(await loadConfig(positionals[0]!), values.old, values.new);
  print(report);
  const known = new Set(report.invalid.filter((p) => p.startsWith("old: ")).map((p) => p.slice(5)));
  const broken = report.invalid.some((p) => p.startsWith("new: ") && !known.has(p.slice(5)));
  if (broken || report.results.some((r) => r.verdict === "changed")) return 1;
  return report.results.every((r) => r.verdict === "same") ? 0 : 2;
}

process.once("SIGINT", () => process.exit(130)); // Runs the exit handler, which stops the servers.
process.once("SIGTERM", () => process.exit(143));
try {
  process.exitCode = await main();
} catch (error) {
  console.error(`contract-rehearsal: ${(error as Error).message}`);
  process.exitCode = 2;
}
