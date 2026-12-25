// What four consumers of the bakery API do. `given` is the situation. The returned value is what
// matters to the consumer in the end, and only that is compared between two versions.

async function place(api, orders) {
  for (const order of orders) await api.post("/orders", order);
}

export const workflows = [
  {
    name: "nightly bookkeeping",
    given: {
      orders: [450, 1200, 300, 800, 650, 2100, 990, 500, 720].map((cents, i) => ({
        customer: ["Ana", "Ben", "Chloe"][i % 3],
        cents,
      })),
      pageSize: 3,
    },
    async run(api, { orders, pageSize }) {
      await place(api, orders);
      const booked = [];
      for (let after = 0; ; ) {
        const page = (await api.get(`/orders?after=${after}&limit=${pageSize}`)).body.orders;
        booked.push(...page);
        if (page.length < pageSize) break;
        after = page.at(-1).id;
      }
      return { booked: booked.map((o) => o.id), cents: booked.reduce((sum, o) => sum + o.cents, 0) };
    },
  },
  {
    name: "cancel button, tapped twice",
    given: { orders: [{ customer: "Dev", cents: 900 }] },
    async run(api, { orders }) {
      await place(api, orders);
      await api.post("/orders/1/cancel");
      const second = await api.post("/orders/1/cancel");
      return { message: second.status === 200 ? "Your order is cancelled." : "Something went wrong." };
    },
  },
  {
    name: "checkout on a bad connection",
    given: { order: { customer: "Elif", cents: 1500 }, attempts: 3 },
    async run(api, { order, attempts }) {
      const ids = [];
      for (let i = 0; i < attempts; i++) {
        ids.push((await api.post("/orders", order, { "idempotency-key": "basket-7" })).body.id);
      }
      return { ordersMade: new Set(ids).size };
    },
  },
  {
    name: "order page",
    given: { orders: [{ customer: "Finn", cents: 350 }] },
    async run(api, { orders }) {
      await place(api, orders);
      const found = (await api.get("/orders/1")).body;
      const missing = await api.get("/orders/99");
      return { title: `${found.customer}: ${(found.cents / 100).toFixed(2)}`, missing: missing.status };
    },
  },
];
