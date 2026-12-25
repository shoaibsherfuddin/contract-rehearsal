import { spawn, type ChildProcess } from "node:child_process";
import { connect, createServer, type AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import type { Api, Json, Reply, Step, Take, Workflow } from "./types.js";

const MOST_REQUESTS = 500;
const START_MS = 10_000;
const TAKE_MS = 30_000;

const running = new Set<ChildProcess>();

function kill(child: ChildProcess): void {
  try {
    process.kill(-child.pid!, "SIGKILL"); // The whole group: the command may have started others.
  } catch {
    // It has already ended.
  }
}
process.on("exit", () => running.forEach(kill));

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer().once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => done(port));
    });
  });
}

const answers = (port: number) =>
  new Promise<boolean>((done) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => (socket.destroy(), done(true)));
    socket.once("error", () => done(false));
  });

async function start(command: string[], folder: string): Promise<{ base: string; stop(): Promise<void> }> {
  const port = await freePort();
  const [program, ...args] = command;
  const child = spawn(program!, args, {
    cwd: folder,
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "ignore", "pipe"],
    detached: true,
  });
  running.add(child);
  let printed = "";
  let problem: string | undefined;
  child.stderr!.on("data", (data) => (printed = (printed + data).slice(-2000)));
  const ended = new Promise<void>((done) => {
    child.once("error", (error) => ((problem = error.message), done()));
    child.once("close", (code) => ((problem ??= `it ended with code ${code}`), done()));
  });
  const stop = async () => {
    kill(child);
    await ended;
    running.delete(child);
  };
  const until = Date.now() + START_MS;
  while (!(await answers(port))) {
    if (Date.now() > until) problem ??= `nothing listens on PORT after ${START_MS / 1000} s`;
    if (problem) {
      await stop();
      throw new Error(`cannot start "${command.join(" ")}": ${problem}\n${printed}`.trim());
    }
    await sleep(10);
  }
  return { base: `http://127.0.0.1:${port}`, stop };
}

class Recorder implements Api {
  steps: Step[] = [];
  constructor(readonly base: string) {}

  private async call(method: string, path: string, sent?: Json, headers: Record<string, string> = {}): Promise<Reply> {
    if (this.steps.length >= MOST_REQUESTS) throw new Error(`more than ${MOST_REQUESTS} requests`);
    const response = await fetch(this.base + path, {
      method,
      headers: sent === undefined ? headers : { "content-type": "application/json", ...headers },
      redirect: "manual",
      ...(sent === undefined ? {} : { body: JSON.stringify(sent) }),
    });
    const text = await response.text();
    let body: Json = text;
    try {
      body = JSON.parse(text);
    } catch {
      // Not JSON. The consumer gets the text.
    }
    this.steps.push({ method, path, ...(sent === undefined ? {} : { sent }), status: response.status, body });
    return { status: response.status, body: structuredClone(body) };
  }
  get = (path: string, headers?: Record<string, string>) => this.call("GET", path, undefined, headers);
  post = (path: string, body?: Json, headers?: Record<string, string>) => this.call("POST", path, body, headers);
  put = (path: string, body?: Json, headers?: Record<string, string>) => this.call("PUT", path, body, headers);
  delete = (path: string, headers?: Record<string, string>) => this.call("DELETE", path, undefined, headers);
}

/** Plays a workflow once against a server that was started only for this. */
export async function play(
  version: { start: string[] },
  folder: string,
  workflow: Workflow,
  given: Json,
): Promise<Take> {
  const server = await start(version.start, folder);
  const api = new Recorder(server.base);
  const late = new AbortController();
  try {
    const outcome = await Promise.race([
      workflow.run(api, structuredClone(given)),
      sleep(TAKE_MS, undefined, { signal: late.signal }).then(() => {
        throw new Error(`no result after ${TAKE_MS / 1000} s`);
      }),
    ]);
    // As JSON, so that both versions are compared in the same form.
    return { outcome: JSON.parse(JSON.stringify(outcome ?? null)), steps: api.steps };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error), steps: api.steps };
  } finally {
    late.abort();
    await server.stop();
  }
}
