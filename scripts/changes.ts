// Tries every change of the example API on its own: what does a schema check say, what do consumers notice?
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.js";
import { rehearse } from "../src/rehearse.js";

const CHANGES = [
  "gift-note",
  "fields-reordered",
  "cents-as-text",
  "newest-first",
  "smaller-pages",
  "cancel-once",
  "keys-ignored",
  "cancelled-hidden",
];

const config = await loadConfig(fileURLToPath(new URL("../../example/rehearsal.json", import.meta.url)));
console.log("| Change | Schema check | Consumers that notice |\n| --- | --- | --- |");
for (const change of CHANGES) {
  const versions = { old: { start: ["node", "server.mjs"] }, new: { start: ["node", "server.mjs", change] } };
  const report = await rehearse({ ...config, versions }, "old", "new");
  const noticed = report.results.filter((r) => r.verdict !== "same").map((r) => r.name);
  console.log(`| ${change} | ${report.invalid.length ? "fails" : "passes"} | ${noticed.join(", ") || "none"} |`);
}
