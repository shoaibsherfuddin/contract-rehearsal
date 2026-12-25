// The orders of an invented bakery. The arguments are the changes that this version contains.
import { createServer } from "node:http";

const changes = new Set(process.argv.slice(2));
const orders = [];
const keys = new Map();

const show = (order) => {
  const { id, customer, cents, status } = order;
  if (changes.has("cents-as-text")) return { id, customer, cents: String(cents), status };
  if (changes.has("fields-reordered")) return { status, cents, customer, id };
  if (changes.has("gift-note")) return { id, customer, cents, status, gift_note: null };
  return { id, customer, cents, status };
};

const whole = (text, low, high) => (/^\d{1,9}$/.test(text) && +text >= low && +text <= high ? +text : undefined);

function answer(method, url, headers, body) {
  if (method === "POST" && url.pathname === "/orders") {
    const { customer, cents } = body ?? {};
    if (typeof customer !== "string" || !Number.isInteger(cents) || cents < 1) return [400, { error: "wrong order" }];
    const key = headers["idempotency-key"];
    if (key && keys.has(key) && !changes.has("keys-ignored")) return [201, show(keys.get(key))];
    const order = { id: orders.length + 1, customer, cents, status: "open" };
    orders.push(order);
    if (key) keys.set(key, order);
    return [201, show(order)];
  }
  if (method === "GET" && url.pathname === "/orders") {
    let limit = whole(url.searchParams.get("limit") ?? "20", 1, 100);
    const after = whole(url.searchParams.get("after") ?? "0", 0, 1e9);
    if (limit === undefined || after === undefined) return [400, { error: "wrong limit or after" }];
    if (changes.has("smaller-pages")) limit = Math.min(limit, 2);
    let found = orders.filter((o) => o.id > after);
    if (changes.has("newest-first")) found.reverse();
    if (changes.has("cancelled-hidden")) found = found.filter((o) => o.status !== "cancelled");
    return [200, { orders: found.slice(0, limit).map(show) }];
  }
  const [, id, cancel] = /^\/orders\/(\d+)(\/cancel)?$/.exec(url.pathname) ?? [];
  const order = orders[id - 1];
  if (!order) return [404, { error: "not found" }];
  if (method === "GET" && !cancel) return [200, show(order)];
  if (method === "POST" && cancel) {
    if (order.status === "cancelled" && changes.has("cancel-once")) return [409, { error: "already cancelled" }];
    order.status = "cancelled";
    return [200, show(order)];
  }
  return [404, { error: "not found" }];
}

createServer(async (request, response) => {
  let text = "";
  for await (const part of request) text += part;
  let status = 400;
  let body = { error: "not JSON" };
  try {
    const url = new URL(request.url, "http://localhost");
    [status, body] = answer(request.method, url, request.headers, text ? JSON.parse(text) : undefined);
  } catch {
    // The 400 from above.
  }
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}).listen(Number(process.env.PORT), "127.0.0.1");
