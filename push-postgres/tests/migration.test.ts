import { test, expect } from "bun:test";
import { SQL } from "bun";
import {
  inventoryLegacyDispatch,
  IDEMPOTENT_OPERATION_POSTGRES_SCHEMA,
} from "../src";
test.skipIf(!process.env.DISPATCH_TEST_DATABASE_URL)(
  "inventory only, including completed legacy keys",
  async () => {
    const db = new SQL(process.env.DISPATCH_TEST_DATABASE_URL!);
    try {
      await db.unsafe(IDEMPOTENT_OPERATION_POSTGRES_SCHEMA).simple();
      for (const n of [
        "dispatch-push-fanout",
        "dispatch.provider-failover",
        "other",
      ])
        await db.unsafe(
          "INSERT INTO absolute_idempotent_operations(operation_id,state,fingerprint,updated_at_ms) VALUES ($1,'completed','private',1)",
          [JSON.stringify([n, null, null, null, "old"])],
        );
      const rows = await inventoryLegacyDispatch({
        transaction: async (run) =>
          run({
            query: async (q, v) => ({
              rows: await db.unsafe(q, [...(v ?? [])] as never),
            }),
          }),
      });
      expect(rows.length).toBe(2);
      expect(rows.every((r) => r.disposition === "quarantined")).toBe(true);
      expect(JSON.stringify(rows)).not.toContain("private");
      expect(
        (await db.unsafe("SELECT * FROM absolute_idempotent_operations"))
          .length,
      ).toBe(3);
    } finally {
      await db.close();
    }
  },
);
