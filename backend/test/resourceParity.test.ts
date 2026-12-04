import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

process.env.DATABASE_PATH = ":memory:";
process.env.KAGOCHI_POSTGRES_TEST_MODE = "1";

const { getDb } = await import("../src/database.js");
const { sqliteStore } = await import("../src/sqliteStore.js");
const { postgresStore } = await import("../src/postgresStore.js");
const { postgresPool, initializePostgresSchema } = await import("../src/postgres.js");
const { resourceTables } = await import("../src/store.js");
const { schemaStatements } = await import("../src/postgres.js");

after(async () => {
  getDb().close();
  if (postgresPool) await postgresPool.end();
});

function declaredColumns(sql: string, table: string): string[] {
  const match = sql.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\(([\\s\\S]*?)\\n\\s*\\)`));
  assert.ok(match, `Missing PostgreSQL table ${table}`);
  return match[1]
    .split("\n")
    .map((line) => line.trim().match(/^([a-z_]+)\s+/)?.[1])
    .filter((column): column is string => column !== undefined);
}

describe("reproduction resource schema parity", () => {
  for (const adapter of [
    { name: "SQLite", store: sqliteStore, skip: false },
    { name: "PostgreSQL", store: postgresStore, skip: process.env.TEST_DATABASE_URL?.trim() ? false : "Skipped: set TEST_DATABASE_URL to run PostgreSQL parity tests" },
  ]) {
    it(`can create, list, update, and delete both records on ${adapter.name}`, { skip: adapter.skip }, async () => {
      if (adapter.name === "PostgreSQL") await initializePostgresSchema();
      const ownerId = `schema-parity-${crypto.randomUUID()}`;
      await adapter.store.createUser(ownerId, "Schema Test", `${ownerId}@example.test`, "hash");

      try {
        for (const resource of ["meat_production", "calving_events", "weight_records", "feeding", "feed_types"] as const) {
          const { columns } = resourceTables[resource];
          const numericColumns = new Set([
            "count_harvested", "total_weight_kg", "average_weight_kg", "selling_price_per_kg",
            "total_revenue", "weight_kg", "sample_size", "kg_per_unit", "kg_per_unit_override",
          ]);
          const values = Object.fromEntries(columns.map((column) => [
            column,
            numericColumns.has(column) ? 1 : column === "calf_ids" ? "[]" : column === "target_type" ? "cattle" : "",
          ]));
          const id = `${resource}-${crypto.randomUUID()}`;

          assert.equal((await adapter.store.createRecord(resource, id, ownerId, values)).changes, 1);
          assert.equal((await adapter.store.listRecords(resource, ownerId)).some((row) => row.id === id), true);
          assert.equal((await adapter.store.updateRecord(resource, id, ownerId, values)).changes, 1);
          assert.equal((await adapter.store.deleteRecord(resource, id, ownerId)).changes, 1);
        }
      } finally {
        if (adapter.name === "PostgreSQL") await postgresPool?.query("DELETE FROM users WHERE id = $1", [ownerId]);
        else getDb().prepare("DELETE FROM users WHERE id = ?").run(ownerId);
      }
    });
  }

  it("declares exactly resourceTables columns in both SQLite and PostgreSQL initializers", () => {
    const database = getDb();
    const postgresSql = schemaStatements.join("\n");

    for (const resource of ["meat_production", "calving_events", "weight_records", "feeding", "feed_types"] as const) {
      const table = resourceTables[resource].table;
      const expected = ["id", "owner_id", ...resourceTables[resource].columns].sort();
      const sqliteColumns = (database.pragma(`table_info(${table})`) as { name: string }[])
        .map((column) => column.name)
        .sort();
      const postgresColumns = declaredColumns(postgresSql, table).sort();

      assert.deepEqual(sqliteColumns, expected, `SQLite columns differ for ${table}`);
      assert.deepEqual(postgresColumns, expected, `PostgreSQL columns differ for ${table}`);
    }
  });

  it("initializes the live PostgreSQL columns when TEST_DATABASE_URL is set", {
    skip: process.env.TEST_DATABASE_URL?.trim() ? false : "Skipped: set TEST_DATABASE_URL to run PostgreSQL parity tests",
  }, async () => {
    await initializePostgresSchema();
    assert.ok(postgresPool);
    for (const resource of ["meat_production", "calving_events", "weight_records", "feeding", "feed_types"] as const) {
      const table = resourceTables[resource].table;
      const result = await postgresPool.query<{ column_name: string }>(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1",
        [table],
      );
      const expected = ["id", "owner_id", ...resourceTables[resource].columns].sort();
      assert.deepEqual(result.rows.map((row) => row.column_name).sort(), expected, `PostgreSQL columns differ for ${table}`);
    }
  });
});
