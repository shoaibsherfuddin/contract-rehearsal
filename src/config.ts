import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Config, Json, Workflow } from "./types.js";

async function json(path: string): Promise<any> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new Error(`cannot read ${path}: ${(error as Error).message}`);
  }
}

/** Reads the config file. The workflows it names are code and are run. */
export async function loadConfig(path: string): Promise<Config> {
  const folder = dirname(resolve(path));
  const config = await json(path);
  const isCommand = (v: any) => Array.isArray(v?.start) && v.start.length && v.start.every((s: Json) => typeof s === "string");
  if (typeof config?.versions !== "object" || !Object.values(config.versions ?? {}).every(isCommand)) {
    throw new Error(`${path}: "versions" needs a "start" command for each version`);
  }
  if (typeof config.workflows !== "string") throw new Error(`${path}: "workflows" must name a module`);
  const module = await import(pathToFileURL(resolve(folder, config.workflows)).href);
  const workflows: Workflow[] = module.workflows;
  if (!Array.isArray(workflows) || !workflows.length || !workflows.every((w) => w?.name && typeof w.run === "function")) {
    throw new Error(`${config.workflows} must export a list "workflows", each with a name and run()`);
  }
  return {
    versions: config.versions,
    ...(config.openapi ? { openapi: await json(resolve(folder, config.openapi)) } : {}),
    workflows: workflows.map((w) => ({ name: w.name, given: w.given ?? null, run: w.run.bind(w) })),
    folder,
  };
}
