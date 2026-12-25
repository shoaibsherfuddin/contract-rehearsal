export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface Reply {
  status: number;
  body: any; // Whatever the API sent. Consumers know what they expect.
}

/** What a consumer can do. Every call is recorded. */
export interface Api {
  get(path: string, headers?: Record<string, string>): Promise<Reply>;
  post(path: string, body?: Json, headers?: Record<string, string>): Promise<Reply>;
  put(path: string, body?: Json, headers?: Record<string, string>): Promise<Reply>;
  delete(path: string, headers?: Record<string, string>): Promise<Reply>;
}

export interface Workflow {
  name: string;
  given: Json;
  run(api: Api, given: any): Promise<Json>;
}

export interface Step {
  method: string;
  path: string;
  sent?: Json;
  status: number;
  body: Json;
}

/** One workflow, played once against a fresh server. */
export interface Take {
  outcome?: Json;
  /** Set instead of an outcome if the consumer gave up with an error. */
  error?: string;
  steps: Step[];
}

export interface Config {
  versions: Record<string, { start: string[] }>;
  openapi?: Json;
  workflows: Workflow[];
  /** The folder of the config file. Servers are started there. */
  folder: string;
}
