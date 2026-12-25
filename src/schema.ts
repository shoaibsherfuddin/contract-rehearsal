import { Ajv2020 } from "ajv/dist/2020.js";
import type { Json, Step } from "./types.js";

type Node = { [key: string]: any };
const escape = (part: string) => part.replaceAll("~", "~0").replaceAll("/", "~1");

/** Says what is wrong with a response according to an OpenAPI 3.1 description, or nothing. */
export function responseCheck(openapi: Json): (step: Step) => string | undefined {
  const document = openapi as Node;
  const ajv = new Ajv2020({ strict: false, validateFormats: false });
  ajv.addSchema(document, "api", undefined, false);

  const follow = (parts: string[]): string[] | undefined => {
    let node: Node | undefined = document;
    for (const part of parts) node = node?.[part];
    if (!node) return undefined;
    const ref = node["$ref"] as string | undefined;
    return ref ? follow(ref.slice(2).split("/")) : parts;
  };

  return (step) => {
    const parts = step.path.split("?")[0]!.split("/");
    const fits = (template: string) => {
      const wanted = template.split("/");
      return wanted.length === parts.length && wanted.every((w, i) => w === parts[i] || (/^\{.+\}$/.test(w) && parts[i]));
    };
    // A path without variables wins over one with variables.
    const template = Object.keys(document["paths"] ?? {}).filter(fits).sort((a, b) => a.split("{").length - b.split("{").length)[0];
    if (template === undefined) return "this path is not described";
    const response = follow(["paths", template, step.method.toLowerCase(), "responses", String(step.status)]);
    if (!response) return "this response is not described";
    const schema = follow([...response, "content", "application/json", "schema"]);
    if (!schema) return undefined;
    const validate = ajv.compile({ $ref: `api#/${schema.map(escape).map(encodeURIComponent).join("/")}` });
    if (validate(step.body)) return undefined;
    const { instancePath, message } = validate.errors![0]!;
    return `${instancePath.slice(1).replace(/\d+/g, "*").replaceAll("/", ".") || "body"} ${message}`;
  };
}
