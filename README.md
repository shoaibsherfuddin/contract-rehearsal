# contract-rehearsal

**Your new API version passes the schema check. Will the programs that use it still get the right result?**

Here is an invented bakery API. Version 2 lists the newest orders first. Every field is still there and has the right type, so all 64 responses are valid. But the nightly bookkeeping reads page by page and asks for orders *after* the last id it saw:

```console
$ npm run build
$ node build/src/cli.js example/rehearsal.json --old 1 --new 2
CHANGED   nightly bookkeeping
          booked: missing 1, 2, 3, 4, 5, 6
          booked: extra 8, 9
          cents: 7710 -> 3430

          Smallest example found (37 replays):
          given {"orders":[{"customer":"","cents":1},{"customer":"","cents":1}],"pageSize":1}
          1. POST /orders {"customer":"","cents":1}
          2. POST /orders {"customer":"","cents":1}
          3. GET /orders?after=0&limit=1
               body.orders.0.id: 1 -> 2
          In the end: booked: missing 1; cents: 2 -> 1
...
schema    all 64 responses are valid
new field gift_note

A schema check alone would have passed.
$ echo $?
1
```

Six of nine orders were never booked and two were booked twice, without any error. `contract-rehearsal` replays what consumers do against both versions, compares **what they end up with**, and shrinks the problem to the smallest example it can find.

Version 2 also adds a field, `gift_note`. That breaks nobody, so it is mentioned and is not a failure.

## Run it

You need Node 20 or newer, on macOS or Linux. Everything stays on `127.0.0.1`.

```sh
git clone https://github.com/shoaibsherfuddin/contract-rehearsal && cd contract-rehearsal
npm ci
npm run demo      # the output above, in a few seconds; it exits with 1 because it finds problems
npm test
npm run changes   # the table below
```

## What a schema check sees, and what consumers notice

Eight changes to the example API, one at a time, with four consumers:

| Change | Schema check | Who notices |
| --- | --- | --- |
| A new optional field | passes | nobody |
| Fields in another order | passes | nobody |
| `cents` becomes text | **fails** | nightly bookkeeping |
| Newest first | passes | **nightly bookkeeping** |
| Pages may be smaller than asked for | passes | **nightly bookkeeping** |
| Cancelling twice gives 409, which is a documented answer | passes | **cancel button, tapped twice** |
| Idempotency keys are ignored | passes | **checkout on a bad connection** |
| Cancelled orders are no longer listed | passes | nobody |

**The last row is the limit of this method.** The change is real, but none of the four consumers lists orders after a cancellation, so nothing is found. A rehearsal only covers what somebody has written down.

## Use it for your API

A config names a start command for each version. The server must listen on the port in `PORT`:

```json
{
  "versions": {
    "1": { "start": ["node", "server-v1.mjs"] },
    "2": { "start": ["node", "server-v2.mjs"] }
  },
  "openapi": "openapi.json",
  "workflows": "workflows.mjs"
}
```

`openapi` is optional. Without it no schema is checked, and the report says so.

A workflow is what one consumer does. It returns only what matters to that consumer in the end:

```js
{
  name: "cancel button, tapped twice",
  given: { orders: [{ customer: "Dev", cents: 900 }] },
  async run(api, { orders }) {
    for (const order of orders) await api.post("/orders", order);
    await api.post("/orders/1/cancel");
    const second = await api.post("/orders/1/cancel");
    return { message: second.status === 200 ? "Your order is cancelled." : "Something went wrong." };
  },
}
```

The exit code fits a CI step: **0** if nothing changed for anybody, **1** if a consumer gets another result or the new version has a schema problem that the old one does not have, and **2** if it cannot tell. [This repository's own CI](.github/workflows/check.yml) requires a 0 for the repaired version and a 1 for the broken one.

## How it works

- **A fresh server for every replay.** Nothing is left over from the last one.
- **The old version is played twice.** If the two results differ, the workflow depends on chance or time, and it is reported as unstable instead of being blamed on the new version.
- **Shrinking** leaves out parts of lists, and makes numbers smaller and texts shorter, as long as the old version works and the new one fails in the same way. That means it gives up with the same error, or what its consumer ends up with again has at least one difference at the same place and of the same kind as one in the original example. The kind is the JSON type of the old value and of the new value (missing counts as its own type), and list positions in the place are ignored. It stops when no single step helps, or after 200 replays. That is a small example, not always the smallest one possible.
- **Results are compared, not responses.** Comparing all responses would report every new field, and the reader would soon stop looking. The first different response is only used to explain a changed result.

## Limits

- It needs an API that can start on your machine with an empty state. Outside services must be replaced.
- Results that contain times or random ids are unstable until the workflow leaves them out.
- Workflows are code and run with your rights, like tests. Only use ones you trust.
- The schema check covers JSON responses in OpenAPI 3.1, not requests or headers. A response is looked up by its exact status, then by a range such as `2XX`, then `default`.
- A schema problem that the old version already has is not held against the new one. Problems are matched by method, path template such as `/orders/{id}` and what is wrong, and for a response that is not described also by its status.
- While shrinking, two faults at the same place and of the same kind, say two wrong numbers in one field, cannot be told apart.
- Requests are sent one after another as the workflow makes them. It does not look for races or measure speed.

MIT license. The bakery, its orders and its customers are invented. [Ajv](https://ajv.js.org) does the schema validation.
