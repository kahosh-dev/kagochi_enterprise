import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import request from "supertest";

process.env.DATABASE_PATH = ":memory:";
process.env.JWT_SECRET = "test-secret-that-is-at-least-32-characters-long";
process.env.GEMINI_API_KEY = "";
process.env.ALLOW_REGISTRATION = "false";
process.env.CORS_ORIGINS = "http://localhost:5173";
process.env.KAGOCHI_POSTGRES_TEST_MODE = "1";

const database = await import("../src/database.js");
const { sqliteStore } = await import("../src/sqliteStore.js");
const { postgresStore } = await import("../src/postgresStore.js");
const { postgresPool, initializePostgresSchema } = await import("../src/postgres.js");
const { createApp } = await import("../src/app.js");
const { hashPassword } = await import("../src/auth.js");
const { getNairobiToday } = await import("../src/age.js");

const PASSWORD = "Correct-horse-42";
const postgresEnabled = Boolean(process.env.TEST_DATABASE_URL?.trim());
const adapters = [
  {
    name: "SQLite",
    store: sqliteStore,
    skip: false,
    all<T extends Record<string, unknown>>(sql: string, values: unknown[] = []): Promise<T[]> {
      return Promise.resolve(database.db.prepare(sql).all(...values) as T[]);
    },
    async run(sql: string, values: unknown[] = []): Promise<number> {
      return Number(database.db.prepare(sql).run(...values).changes);
    },
  },
  {
    name: "PostgreSQL",
    store: postgresStore,
    skip: !postgresEnabled && "Skipped: set TEST_DATABASE_URL to run PostgreSQL reproduction tests",
    async all<T extends Record<string, unknown>>(sql: string, values: unknown[] = []): Promise<T[]> {
      if (!postgresPool) throw new Error("TEST_DATABASE_URL is required for PostgreSQL integration tests.");
      let parameterizedCount = 0;
      const parameterized = sql.replace(/\?/g, () => `$${(parameterizedCount += 1)}`);
      return (await postgresPool.query<T>(parameterized, values)).rows;
    },
    async run(sql: string, values: unknown[] = []): Promise<number> {
      if (!postgresPool) throw new Error("TEST_DATABASE_URL is required for PostgreSQL integration tests.");
      let parameterizedCount = 0;
      const parameterized = sql.replace(/\?/g, () => `$${(parameterizedCount += 1)}`);
      const result = await postgresPool.query(parameterized, values);
      return result.rowCount ?? 0;
    },
  },
];

type TestAdapter = (typeof adapters)[number];

function first<T extends Record<string, unknown>>(rows: T[]): T {
  assert.ok(rows[0], "Expected a database row");
  return rows[0];
}

function insertFailureTrigger(adapter: TestAdapter, name: string, table: string, predicate: string, message: string): Promise<void> {
  if (adapter.name === "SQLite") {
    return adapter.run(
      `CREATE TRIGGER ${name} BEFORE INSERT ON ${table} WHEN ${predicate}
       BEGIN SELECT RAISE(FAIL, '${message}'); END`,
    ).then(() => undefined);
  }
  const functionName = `${name}_function`;
  return adapter.run(
    `CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN IF ${predicate} THEN RAISE EXCEPTION '${message}'; END IF; RETURN NEW; END $$`,
  ).then(async () => {
    await adapter.run(`CREATE TRIGGER ${name} BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION ${functionName}()`);
  });
}

async function removeFailureTrigger(adapter: TestAdapter, name: string): Promise<void> {
  if (adapter.name === "SQLite") {
    await adapter.run(`DROP TRIGGER ${name}`);
    return;
  }
  await adapter.run(`DROP TRIGGER ${name} ON ${name.startsWith("reject_test_calf") ? "event_audit_log" : "population_events"}`);
  await adapter.run(`DROP FUNCTION ${name}_function()`);
}

for (const adapter of adapters) {
  describe(`${adapter.name} livestock, weight, and harvest scenarios`, () => {
    const app = createApp({ store: adapter.store, ai: null });
    const adapterIt = (name: string, fn: () => void | Promise<void>) =>
      it(name, { skip: adapter.skip }, fn);
    let ownerId = "";
    let agent: ReturnType<typeof request.agent>;

    before(async () => {
      if (adapter.name === "PostgreSQL" && postgresEnabled) await initializePostgresSchema();
    });

    beforeEach(async () => {
      ownerId = crypto.randomUUID();
      await adapter.store.createUser(ownerId, "Reproduction Test", `${ownerId}@example.test`, await hashPassword(PASSWORD));
      agent = request.agent(app);
      const login = await agent.post("/api/auth/login").send({ email: `${ownerId}@example.test`, password: PASSWORD });
      assert.equal(login.status, 200, JSON.stringify(login.body));
    });

    afterEach(async () => {
      if (ownerId) await adapter.run("DELETE FROM users WHERE id = ?", [ownerId]);
    });

    adapterIt("rolls back calving, dam, calves, and birth ledger when the final write fails", async () => {
      const dam = await createDam(agent);
      const trigger = `reject_test_calf_${crypto.randomUUID().replace(/-/g, "")}`;
      await insertFailureTrigger(
        adapter,
        trigger,
        "event_audit_log",
        "NEW.after_state LIKE '%Stillborn from calving event%'",
        "forced final write failure",
      );
      try {
        const response = await recordCalving(agent, dam, "2024-01-01", [
          { name: "Stillborn", sex: "male", outcome: "stillborn" },
        ]);
        assert.equal(response.status, 500);
        assert.equal(Number(first(await adapter.all("SELECT COUNT(*) AS count FROM calving_events")).count), 0);
        assert.equal(Number(first(await adapter.all("SELECT has_calved FROM livestock WHERE id = ?", [dam])).has_calved), 0);
        assert.equal(Number(first(await adapter.all("SELECT COUNT(*) AS count FROM livestock WHERE dam_id = ?", [dam])).count), 0);
        assert.equal(Number(first(await adapter.all("SELECT COUNT(*) AS count FROM population_events")).count), 0);
      } finally {
        await removeFailureTrigger(adapter, trigger);
      }
    });

    adapterIt("records stillbirths and twins, and rejects invalid or foreign dams", async () => {
      const dam = await createDam(agent);
      const stillborn = await recordCalving(agent, dam, "2024-01-01", [
        { name: "Stillborn", sex: "male", outcome: "stillborn" },
      ]);
      assert.equal(stillborn.status, 201);
      const calf = first(await adapter.all("SELECT id, status FROM livestock WHERE dam_id = ?", [dam]));
      assert.equal(calf.status, "deceased");
      const sameDayEvents = await adapter.all(
        "SELECT event_type, count, date FROM population_events WHERE target_id = ? ORDER BY event_type",
        [calf.id],
      );
      assert.deepEqual(sameDayEvents.map((event) => [event.event_type, Number(event.count), event.date]), [
        ["addition", 1, "2024-01-01"],
        ["death", 1, "2024-01-01"],
      ]);

      const twinsDam = await createDam(agent);
      const twins = await recordCalving(agent, twinsDam, "2024-01-01", [
        { name: "Twin A", sex: "female", outcome: "alive" },
        { name: "Twin B", sex: "male", outcome: "alive" },
        { name: "Twin C", sex: "female", outcome: "alive" },
      ]);
      assert.equal(twins.status, 201, JSON.stringify(twins.body));
      assert.equal(Number(first(await adapter.all("SELECT COUNT(*) AS count FROM livestock WHERE dam_id = ?", [twinsDam])).count), 3);

      const maleDam = await createDam(agent, { name: "Bull", sex: "male" });
      assert.equal((await recordCalving(agent, maleDam)).status, 422);
      const otherOwner = crypto.randomUUID();
      await adapter.store.createUser(otherOwner, "Other Owner", `${otherOwner}@example.test`, await hashPassword(PASSWORD));
      const otherAgent = request.agent(app);
      await otherAgent.post("/api/auth/login").send({ email: `${otherOwner}@example.test`, password: PASSWORD });
      assert.equal((await recordCalving(otherAgent, twinsDam)).status, 404);
      await adapter.run("DELETE FROM users WHERE id = ?", [otherOwner]);
    });

    adapterIt("uses calving history as of the milk date and blocks deletion when later milk exists", async () => {
      const dam = await createDam(agent, { hasCalved: true });
      const noHistory = await agent.post("/api/farm/production").send({
        type: "milk", quantity: 1, unit: "litres", date: getNairobiToday(), targetId: dam,
      });
      assert.equal(noHistory.status, 422);

      const calvedDam = await createDam(agent);
      const event = await recordCalving(agent, calvedDam, "2024-02-01");
      assert.equal(event.status, 201);
      assert.equal((await agent.post("/api/farm/production").send({
        type: "milk", quantity: 1, unit: "litres", date: "2024-01-31", targetId: calvedDam,
      })).status, 422);
      assert.equal((await agent.post("/api/farm/production").send({
        type: "milk", quantity: 1, unit: "litres", date: "2024-02-01", targetId: calvedDam,
      })).status, 201);
      const blocked = await agent.delete(`/api/farm/calving_events/${event.body.id}`);
      assert.equal(blocked.status, 422);
      assert.match(blocked.body.error, /milk/i);
    });

    adapterIt("derives confirmed-cow stage and date-based milk eligibility identically per store", async () => {
      const dam = await createDam(agent);
      const confirmation = await agent.post("/api/farm/livestock/confirm-calvings").send({
        confirmations: [{ livestockId: dam, priorCalvings: 2, firstCalvedOn: "2024-06-01" }],
      });
      assert.equal(confirmation.status, 200, JSON.stringify(confirmation.body));
      const livestock = await agent.get("/api/farm/livestock");
      const cow = livestock.body.livestock.find((animal: { id: string }) => animal.id === dam);
      assert.equal(cow.computedStage, "cow");
      assert.equal(cow.has_calved, 1);
      assert.equal((await agent.post("/api/farm/production").send({
        type: "milk", quantity: 1, unit: "litres", date: "2024-05-31", targetId: dam,
      })).status, 422);
      assert.equal((await agent.post("/api/farm/production").send({
        type: "milk", quantity: 1, unit: "litres", date: "2024-06-01", targetId: dam,
      })).status, 201);

      const eventBackedDam = await createDam(agent);
      assert.equal((await agent.post("/api/farm/livestock/confirm-calvings").send({
        confirmations: [{ livestockId: eventBackedDam, priorCalvings: 1, firstCalvedOn: "2024-06-01" }],
      })).status, 200);
      assert.equal((await recordCalving(agent, eventBackedDam, "2024-01-01")).status, 201);
      assert.equal((await agent.post("/api/farm/production").send({
        type: "milk", quantity: 1, unit: "litres", date: "2024-03-01", targetId: eventBackedDam,
      })).status, 201, "an earlier recorded calving takes precedence over a later confirmed date");

      const unknownDateDam = await createDam(agent);
      assert.equal((await agent.post("/api/farm/livestock/confirm-calvings").send({
        confirmations: [{ livestockId: unknownDateDam, priorCalvings: 1 }],
      })).status, 200);
      assert.equal((await agent.post("/api/farm/production").send({
        type: "milk", quantity: 1, unit: "litres", date: "2021-01-01", targetId: unknownDateDam,
      })).status, 201, "an unknown first-calving date preserves historical milk eligibility");
    });

    adapterIt("scopes cow confirmation, harvest, and weight requests to the authenticated owner", async () => {
      const bull = await createDam(agent, { name: "Owner Scoped Bull", sex: "male" });
      const otherOwnerId = crypto.randomUUID();
      await adapter.store.createUser(
        otherOwnerId,
        "Other Owner",
        `${otherOwnerId}@example.test`,
        await hashPassword(PASSWORD),
      );
      try {
        const otherAgent = request.agent(app);
        const login = await otherAgent.post("/api/auth/login").send({
          email: `${otherOwnerId}@example.test`,
          password: PASSWORD,
        });
        assert.equal(login.status, 200, JSON.stringify(login.body));

        const confirm = await otherAgent.post("/api/farm/livestock/confirm-calvings").send({
          confirmations: [{ livestockId: bull, priorCalvings: 1 }],
        });
        assert.equal(confirm.status, 404);
        assert.equal(Number(first(await adapter.all(
          "SELECT prior_calvings FROM livestock WHERE id = ? AND owner_id = ?",
          [bull, ownerId],
        )).prior_calvings), 0);
        assert.equal(Number(first(await adapter.all(
          "SELECT COUNT(*) AS count FROM event_audit_log WHERE owner_id = ? AND event_id = ?",
          [ownerId, bull],
        )).count), 0);

        const harvest = await otherAgent.post("/api/farm/meat_production")
          .set("Idempotency-Key", `foreign-harvest-${crypto.randomUUID()}`)
          .send({
            targetId: bull,
            targetName: "Owner Scoped Bull",
            species: "cattle",
            date: getNairobiToday(),
            countHarvested: 1,
            totalWeightKg: 300,
            averageWeightKg: 300,
            sellingPricePerKg: 0,
            totalRevenue: 0,
            destination: "home_use",
          });
        assert.equal(harvest.status, 422);
        assert.match(harvest.body.error, /not found/i);
        assert.equal(Number(first(await adapter.all(
          "SELECT COUNT(*) AS count FROM meat_production WHERE owner_id = ? AND target_id = ?",
          [ownerId, bull],
        )).count), 0);
        assert.equal(Number(first(await adapter.all(
          "SELECT COUNT(*) AS count FROM population_events WHERE owner_id = ? AND target_id = ?",
          [ownerId, bull],
        )).count), 0);

        const weight = await otherAgent.post("/api/farm/weight_records").send({
          targetType: "cattle",
          targetId: bull,
          date: getNairobiToday(),
          weightKg: 300,
          sampleSize: 1,
        });
        assert.equal(weight.status, 404);
        assert.equal(Number(first(await adapter.all(
          "SELECT COUNT(*) AS count FROM weight_records WHERE owner_id = ? AND target_id = ?",
          [ownerId, bull],
        )).count), 0);
      } finally {
        await adapter.run("DELETE FROM users WHERE id = ?", [otherOwnerId]);
      }
    });

    adapterIt("requires authentication for the new confirmation, weight, and harvest routes", async () => {
      const today = getNairobiToday();
      const checks: Array<() => Promise<{ status: number }>> = [
        () => request(app).post("/api/farm/livestock/confirm-calvings").send({ confirmations: [] }),
        () => request(app).get("/api/farm/weight_records"),
        () => request(app).post("/api/farm/weight_records").send({}),
        () => request(app).put("/api/farm/weight_records/weight-id").send({}),
        () => request(app).delete("/api/farm/weight_records/weight-id"),
        () => request(app).get("/api/farm/meat_production"),
        () => request(app).post("/api/farm/meat_production").send({}),
        () => request(app).put("/api/farm/meat_production/harvest-id").send({}),
        () => request(app).delete("/api/farm/meat_production/harvest-id"),
        () => request(app).post("/api/farm/production").send({
          type: "milk", quantity: 1, unit: "litres", date: today,
        }),
        () => request(app).put("/api/farm/livestock/livestock-id").send({}),
      ];
      for (const check of checks) {
        const response = await check();
        assert.equal(response.status, 401);
      }
    });

    adapterIt("validates and owner-scopes animal and poultry weight records", async () => {
      const bull = await createDam(agent, { name: "Weight Check Bull", sex: "male" });
      const batch = await createBatch(agent, 20);
      const today = getNairobiToday();
      const invalid = await agent.post("/api/farm/weight_records").send({
        targetType: "cattle", targetId: bull, date: today, weightKg: 0, sampleSize: 1,
      });
      assert.equal(invalid.status, 400);

      const cattleWeight = await agent.post("/api/farm/weight_records").send({
        targetType: "cattle", targetId: bull, date: today, weightKg: 420.5, sampleSize: 1,
      });
      assert.equal(cattleWeight.status, 201, JSON.stringify(cattleWeight.body));
      const poultryWeight = await agent.post("/api/farm/weight_records").send({
        targetType: "poultry", targetId: batch, date: today, weightKg: 1.4, sampleSize: 5,
      });
      assert.equal(poultryWeight.status, 201, JSON.stringify(poultryWeight.body));

      const otherOwnerId = crypto.randomUUID();
      await adapter.store.createUser(
        otherOwnerId,
        "Other Weight Owner",
        `${otherOwnerId}@example.test`,
        await hashPassword(PASSWORD),
      );
      try {
        const otherAgent = request.agent(app);
        await otherAgent.post("/api/auth/login").send({
          email: `${otherOwnerId}@example.test`,
          password: PASSWORD,
        });
        const foreign = await otherAgent.post("/api/farm/weight_records").send({
          targetType: "cattle", targetId: bull, date: today, weightKg: 430, sampleSize: 1,
        });
        assert.equal(foreign.status, 404);
      } finally {
        await adapter.run("DELETE FROM users WHERE id = ?", [otherOwnerId]);
      }
    });

    adapterIt("harvests one bull once and blocks later animal records", async () => {
      const bull = await createDam(agent, { name: "Harvest Test Bull", sex: "male" });
      const harvest = {
        targetId: bull,
        targetName: "Harvest Test Bull",
        species: "cattle",
        date: getNairobiToday(),
        countHarvested: 1,
        totalWeightKg: 380,
        averageWeightKg: 380,
        sellingPricePerKg: 800,
        totalRevenue: 304000,
        destination: "sold",
      };
      const key = `bull-harvest-${crypto.randomUUID()}`;
      const recorded = await agent.post("/api/farm/meat_production")
        .set("Idempotency-Key", key)
        .send(harvest);
      assert.equal(recorded.status, 201, JSON.stringify(recorded.body));
      const replay = await agent.post("/api/farm/meat_production")
        .set("Idempotency-Key", key)
        .send(harvest);
      assert.equal(replay.status, 200);
      assert.equal(replay.body.id, recorded.body.id);
      assert.equal(Number(first(await adapter.all(
        "SELECT COUNT(*) AS count FROM meat_production WHERE owner_id = ? AND target_id = ?",
        [ownerId, bull],
      )).count), 1);
      assert.equal(Number(first(await adapter.all(
        "SELECT COUNT(*) AS count FROM population_events WHERE owner_id = ? AND target_id = ? AND event_type = 'sale'",
        [ownerId, bull],
      )).count), 1);

      const laterWeight = await agent.post("/api/farm/weight_records").send({
        targetType: "cattle",
        targetId: bull,
        date: getNairobiToday(),
        weightKg: 390,
        sampleSize: 1,
      });
      assert.equal(laterWeight.status, 422);
    });

    adapterIt("records harvest income once, updates it on edit, removes it on delete, and counts it once in analytics", async () => {
      const batch = await createBatch(agent, 20);
      const today = getNairobiToday();
      const idempotencyKey = `income-harvest-${crypto.randomUUID()}`;
      const harvest = {
        targetId: batch,
        targetName: "Income Test Broiler",
        species: "poultry",
        date: today,
        countHarvested: 1,
        totalWeightKg: 2,
        averageWeightKg: 2,
        sellingPricePerKg: 50,
        totalRevenue: 100,
        destination: "sold",
        recordIncome: true,
      };
      const created = await agent.post("/api/farm/meat_production")
        .set("Idempotency-Key", idempotencyKey)
        .send(harvest);
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const retried = await agent.post("/api/farm/meat_production")
        .set("Idempotency-Key", idempotencyKey)
        .send(harvest);
      assert.equal(retried.status, 200);
      assert.equal(retried.body.id, created.body.id);

      const incomeRows = await adapter.all<{ id: string; amount: number }>(
        "SELECT id, amount FROM income WHERE owner_id = ?",
        [ownerId],
      );
      assert.equal(incomeRows.length, 1);
      const incomeId = incomeRows[0].id;
      assert.equal(Number(incomeRows[0].amount), 100);
      assert.equal(Number(first(await adapter.all(
        "SELECT COUNT(*) AS count FROM meat_production WHERE owner_id = ? AND idempotency_key = ?",
        [ownerId, idempotencyKey],
      )).count), 1);

      const analyticsBeforeEdit = await agent.get(`/api/farm/summary?from=${today}&to=${today}`);
      assert.equal(analyticsBeforeEdit.status, 200, JSON.stringify(analyticsBeforeEdit.body));
      assert.equal(analyticsBeforeEdit.body.summary.income.total, 100);

      const updated = await agent.put(`/api/farm/meat_production/${created.body.id}`).send({
        ...harvest,
        totalWeightKg: 3,
        averageWeightKg: 3,
        sellingPricePerKg: 60,
        totalRevenue: 180,
      });
      assert.equal(updated.status, 200, JSON.stringify(updated.body));
      const updatedIncome = first(await adapter.all<{ id: string; amount: number }>(
        "SELECT id, amount FROM income WHERE owner_id = ?",
        [ownerId],
      ));
      assert.equal(updatedIncome.id, incomeId);
      assert.equal(Number(updatedIncome.amount), 180);
      const analyticsAfterEdit = await agent.get(`/api/farm/summary?from=${today}&to=${today}`);
      assert.equal(analyticsAfterEdit.body.summary.income.total, 180);

      const deleted = await agent.delete(`/api/farm/meat_production/${created.body.id}`);
      assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
      assert.equal(Number(first(await adapter.all(
        "SELECT COUNT(*) AS count FROM income WHERE owner_id = ?",
        [ownerId],
      )).count), 0);
      const analyticsAfterDelete = await agent.get(`/api/farm/summary?from=${today}&to=${today}`);
      assert.equal(analyticsAfterDelete.body.summary.income.total, 0);
    });

    adapterIt("confirms cows atomically, owner-scoped, with one audit row per animal", async () => {
      const firstCow = await createDam(agent, { name: "Bulk Confirmation One" });
      const secondCow = await createDam(agent, { name: "Bulk Confirmation Two" });
      const partial = await agent.post("/api/farm/livestock/confirm-calvings").send({
        confirmations: [
          { livestockId: firstCow, priorCalvings: 2 },
          { livestockId: "missing-animal", priorCalvings: 1 },
        ],
      });
      assert.equal(partial.status, 404);
      assert.equal(Number(first(await adapter.all(
        "SELECT prior_calvings FROM livestock WHERE id = ? AND owner_id = ?",
        [firstCow, ownerId],
      )).prior_calvings), 0);
      assert.equal(Number(first(await adapter.all(
        "SELECT COUNT(*) AS count FROM event_audit_log WHERE owner_id = ? AND event_id IN (?, ?)",
        [ownerId, firstCow, secondCow],
      )).count), 0);

      const saved = await agent.post("/api/farm/livestock/confirm-calvings").send({
        confirmations: [
          { livestockId: firstCow, priorCalvings: 2 },
          { livestockId: secondCow, priorCalvings: 1, firstCalvedOn: "2024-01-01" },
        ],
      });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      assert.equal(Number(first(await adapter.all(
        "SELECT COUNT(*) AS count FROM event_audit_log WHERE owner_id = ? AND event_id IN (?, ?)",
        [ownerId, firstCow, secondCow],
      )).count), 2);
      assert.deepEqual(
        (await adapter.all<{ prior_calvings: number }>(
          "SELECT prior_calvings FROM livestock WHERE owner_id = ? AND id IN (?, ?) ORDER BY id",
          [ownerId, firstCow, secondCow],
        )).map((row) => Number(row.prior_calvings)).sort(),
        [1, 2],
      );
    });

    adapterIt("deletes unreferenced calves but rejects and lists calf dependencies", async () => {
      const dam = await createDam(agent);
      const event = await recordCalving(agent, dam, "2024-02-01", [
        { name: "Unreferenced calf", sex: "male", outcome: "stillborn" },
      ]);
      const calf = first(await adapter.all("SELECT id FROM livestock WHERE dam_id = ?", [dam]));
      assert.equal((await agent.delete(`/api/farm/calving_events/${event.body.id}`)).status, 200);
      assert.equal(Number(first(await adapter.all("SELECT COUNT(*) AS count FROM livestock WHERE id = ?", [calf.id])).count), 0);
      assert.equal(Number(first(await adapter.all("SELECT COUNT(*) AS count FROM population_events WHERE target_id = ?", [calf.id])).count), 0);
      assert.equal(Number(first(await adapter.all("SELECT has_calved FROM livestock WHERE id = ?", [dam])).has_calved), 0);

      const referencedDam = await createDam(agent);
      const referencedEvent = await recordCalving(agent, referencedDam, "2024-02-01");
      const referencedCalf = first(await adapter.all("SELECT id, name FROM livestock WHERE dam_id = ?", [referencedDam]));
      await adapter.run(
        `INSERT INTO production (id, owner_id, type, quantity, unit, date, target_id)
         VALUES (?, ?, 'eggs', 1, 'pieces', '2024-02-02', ?)`,
        [crypto.randomUUID(), ownerId, referencedCalf.id],
      );
      await adapter.run(
        `INSERT INTO feeding (id, owner_id, animal_type, feed_type, quantity, unit, date, group_name)
         VALUES (?, ?, 'cattle', 'hay', 1, 'kg', '2024-02-02', ?)`,
        [crypto.randomUUID(), ownerId, referencedCalf.name],
      );
      await adapter.run(
        `INSERT INTO vaccinations (id, owner_id, species, target_id, target_name, vaccine_name, date_due)
         VALUES (?, ?, 'cattle', ?, ?, 'test vaccine', '2024-02-02')`,
        [crypto.randomUUID(), ownerId, referencedCalf.id, referencedCalf.name],
      );
      await adapter.run(
        `INSERT INTO population_events (id, owner_id, species, target_id, target_name, event_type, count, date, reason, notes)
         VALUES (?, ?, 'cattle', ?, ?, 'death', 1, '2024-02-03', '', '')`,
        [crypto.randomUUID(), ownerId, referencedCalf.id, referencedCalf.name],
      );
      await adapter.run(
        `INSERT INTO calving_events (id, owner_id, dam_id, dam_name, calf_id, calf_name, calf_sex, calf_ids, calving_date)
         VALUES (?, ?, ?, ?, '', '', 'female', '[]', '2024-02-03')`,
        [crypto.randomUUID(), ownerId, referencedCalf.id, referencedCalf.name],
      );
      const rejected = await agent.delete(`/api/farm/calving_events/${referencedEvent.body.id}`);
      assert.equal(rejected.status, 422, JSON.stringify(rejected.body));
      assert.match(rejected.body.error, /production.*feeding.*vaccination.*population.*calving/i);
      assert.equal(Number(first(await adapter.all("SELECT COUNT(*) AS count FROM livestock WHERE id = ?", [referencedCalf.id])).count), 1);
    });

    adapterIt("keeps harvest ledger changes atomic, date-aware, editable, and idempotent", async () => {
      const batch = await createBatch(agent, 20);
      const trigger = `reject_test_harvest_${crypto.randomUUID().replace(/-/g, "")}`;
      await insertFailureTrigger(
        adapter,
        trigger,
        "population_events",
        `NEW.target_id = '${batch}'`,
        "forced harvest ledger failure",
      );
      try {
        const failed = await recordHarvest(agent, batch, "2025-01-01", 3);
        assert.equal(failed.status, 500);
        assert.equal(Number(first(await adapter.all("SELECT COUNT(*) AS count FROM meat_production WHERE target_id = ?", [batch])).count), 0);
        assert.equal(Number(first(await adapter.all("SELECT current_count FROM poultry_batches WHERE id = ?", [batch])).current_count), 20);
      } finally {
        await removeFailureTrigger(adapter, trigger);
      }

      const key = crypto.randomUUID();
      const created = await recordHarvest(agent, batch, "2025-01-01", 3, key);
      assert.equal(created.status, 201);
      const replay = await recordHarvest(agent, batch, "2025-01-01", 3, key);
      assert.equal(replay.status, 200);
      assert.equal(replay.body.id, created.body.id);
      const record = first(await adapter.all("SELECT event_id FROM meat_production WHERE id = ?", [created.body.id]));
      assert.equal(Number(first(await adapter.all("SELECT COUNT(*) AS count FROM population_events WHERE id = ?", [record.event_id])).count), 1);

      const updated = await agent.put(`/api/farm/meat_production/${created.body.id}`).send({
        targetId: batch, targetName: "Broiler", species: "poultry", date: "2025-02-01",
        countHarvested: 4, totalWeightKg: 8, averageWeightKg: 2,
        sellingPricePerKg: 10, totalRevenue: 80, destination: "sold",
      });
      assert.equal(updated.status, 200, JSON.stringify(updated.body));
      const ledger = first(await adapter.all("SELECT count, date FROM population_events WHERE id = ?", [record.event_id]));
      assert.deepEqual([Number(ledger.count), ledger.date], [4, "2025-02-01"]);
      assert.equal((await agent.delete(`/api/farm/meat_production/${created.body.id}`)).status, 200);
      assert.equal(Number(first(await adapter.all("SELECT COUNT(*) AS count FROM population_events WHERE id = ?", [record.event_id])).count), 0);

      const tooSmall = await createBatch(agent, 2);
      assert.equal((await recordHarvest(agent, tooSmall, "2025-01-01", 3)).status, 422);
      const dead = await createBatch(agent, 1);
      await agent.post("/api/farm/population-events").send({
        species: "poultry", targetId: dead, targetName: "Broiler", eventType: "death", count: 1, date: "2024-12-01",
      });
      assert.equal((await recordHarvest(agent, dead, "2025-01-01", 1)).status, 422);
    });
  });
}

after(async () => {
  database.db.close();
  if (postgresPool) await postgresPool.end();
});

async function createDam(agent: ReturnType<typeof request.agent>, details: Record<string, unknown> = {}): Promise<string> {
  const response = await agent.post("/api/farm/livestock").send({
    name: "Daisy", type: "Cattle", breed: "Friesian", sex: "female",
    ageYears: 5, dateOfBirth: "2020-01-01", dateAdded: "2020-01-01", ...details,
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.id as string;
}

async function recordCalving(
  agent: ReturnType<typeof request.agent>,
  damId: string,
  calvingDate = "2024-01-01",
  calves = [{ name: "Calf", sex: "female", outcome: "alive" }],
) {
  return agent.post("/api/farm/calving_events").send({
    damId, damName: "Daisy", calvingDate, calves,
  });
}

async function createBatch(agent: ReturnType<typeof request.agent>, initialCount: number): Promise<string> {
  const response = await agent.post("/api/farm/poultry").send({
    breed: "Broiler", purpose: "Broiler", initialCount, currentCount: initialCount,
    ageWeeks: 52, hatchDate: "2024-01-01", dateAdded: "2024-01-01",
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.id as string;
}

async function recordHarvest(
  agent: ReturnType<typeof request.agent>,
  targetId: string,
  date: string,
  count: number,
  key = crypto.randomUUID(),
) {
  return agent.post("/api/farm/meat_production").set("Idempotency-Key", key).send({
    targetId, targetName: "Broiler", species: "poultry", date,
    countHarvested: count, totalWeightKg: count * 2, averageWeightKg: 2,
    sellingPricePerKg: 10, totalRevenue: count * 20, destination: "sold",
  });
}
