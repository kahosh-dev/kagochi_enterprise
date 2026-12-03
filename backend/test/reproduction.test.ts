import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import request from "supertest";

process.env.DATABASE_PATH = ":memory:";
process.env.JWT_SECRET = "test-secret-that-is-at-least-32-characters-long";
process.env.GEMINI_API_KEY = "";
process.env.ALLOW_REGISTRATION = "false";
process.env.CORS_ORIGINS = "http://localhost:5173";

const { createApp } = await import("../src/app.js");
const database = await import("../src/database.js");
const { sqliteStore } = await import("../src/sqliteStore.js");
const { hashPassword } = await import("../src/auth.js");
const { getNairobiToday } = await import("../src/age.js");
const { populationAtDate } = await import("../src/population.js");

const PASSWORD = "Correct-horse-42";
const app = createApp({ store: sqliteStore, ai: null });
const today = getNairobiToday();
let alice: ReturnType<typeof request.agent>;
let bob: ReturnType<typeof request.agent>;
let aliceId: string;

function offsetDate(date: string, days: number): string {
  const result = new Date(`${date}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

async function createUser(email: string): Promise<string> {
  const id = crypto.randomUUID();
  database.createUser(id, email.split("@")[0], email, await hashPassword(PASSWORD));
  return id;
}

async function login(email: string) {
  const agent = request.agent(app);
  const response = await agent.post("/api/auth/login").send({ email, password: PASSWORD });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return agent;
}

async function createDam(agent: ReturnType<typeof request.agent>, details: Record<string, unknown> = {}) {
  const response = await agent.post("/api/farm/livestock").send({
    name: "Daisy",
    type: "Cattle",
    breed: "Friesian",
    sex: "female",
    ageYears: 5,
    dateOfBirth: "2020-01-01",
    dateAdded: "2020-01-01",
    ...details,
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.id as string;
}

async function calve(
  agent: ReturnType<typeof request.agent>,
  damId: string,
  calvingDate = "2024-01-01",
  calves = [{ name: "Calf", sex: "female", outcome: "alive" }],
) {
  return agent.post("/api/farm/calving_events").send({
    damId,
    damName: "Daisy",
    calvingDate,
    calves,
  });
}

async function createBatch(agent: ReturnType<typeof request.agent>, initialCount = 20) {
  const response = await agent.post("/api/farm/poultry").send({
    breed: "Broiler",
    purpose: "Broiler",
    initialCount,
    currentCount: initialCount,
    ageWeeks: 52,
    hatchDate: "2024-01-01",
    dateAdded: "2024-01-01",
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.id as string;
}

async function harvest(agent: ReturnType<typeof request.agent>, targetId: string, date = "2025-01-01", count = 3, key = crypto.randomUUID()) {
  return agent.post("/api/farm/meat_production")
    .set("Idempotency-Key", key)
    .send({
      targetId,
      targetName: "Broiler",
      species: "poultry",
      date,
      countHarvested: count,
      totalWeightKg: 6,
      averageWeightKg: 2,
      sellingPricePerKg: 10,
      totalRevenue: 60,
      destination: "sold",
    });
}

before(async () => {
  aliceId = await createUser("alice-reproduction@example.test");
  await createUser("bob-reproduction@example.test");
  alice = await login("alice-reproduction@example.test");
  bob = await login("bob-reproduction@example.test");
});

after(() => database.db.close());

describe("calving transaction and eligibility", () => {
  it("rolls back the calving, dam update, calf registration, and ledger if the final write fails", async () => {
    const damId = await createDam(alice, { category: "heifer" });
    database.db.exec(`
      CREATE TRIGGER reject_test_calf_death_audit
      BEFORE INSERT ON event_audit_log
      WHEN NEW.after_state LIKE '%Stillborn from calving event%'
      BEGIN SELECT RAISE(FAIL, 'forced final write failure'); END
    `);

    try {
      const response = await calve(alice, damId, "2024-01-01", [
        { name: "Stillborn", sex: "male", outcome: "stillborn" },
      ]);
      assert.equal(response.status, 500);
      assert.equal((database.db.prepare("SELECT COUNT(*) AS count FROM calving_events").get() as { count: number }).count, 0);
      const dam = database.db.prepare("SELECT has_calved, category FROM livestock WHERE id = ?").get(damId) as { has_calved: number; category: string };
      assert.equal(dam.has_calved, 0);
      assert.equal(dam.category, "heifer");
      assert.equal((database.db.prepare("SELECT COUNT(*) AS count FROM livestock WHERE dam_id = ?").get(damId) as { count: number }).count, 0);
      assert.equal((database.db.prepare("SELECT COUNT(*) AS count FROM population_events").get() as { count: number }).count, 0);
    } finally {
      database.db.exec("DROP TRIGGER reject_test_calf_death_audit");
    }
  });

  it("records a stillborn calf as born and dead on the same date without increasing live count", async () => {
    const damId = await createDam(alice);
    const response = await calve(alice, damId, "2024-01-01", [
      { name: "Stillborn", sex: "male", outcome: "stillborn" },
    ]);
    assert.equal(response.status, 201, JSON.stringify(response.body));

    const calf = database.db.prepare("SELECT id, status FROM livestock WHERE dam_id = ?").get(damId) as { id: string; status: string };
    const events = database.db.prepare("SELECT id, event_type, count, date FROM population_events WHERE target_id = ? ORDER BY event_type").all(calf.id) as { id: string; event_type: "addition" | "death"; count: number; date: string }[];
    assert.deepEqual(events, [
      { id: events[0].id, event_type: "addition", count: 1, date: "2024-01-01" },
      { id: events[1].id, event_type: "death", count: 1, date: "2024-01-01" },
    ]);
    assert.equal(populationAtDate(0, events, "2024-01-01"), 0);
    assert.equal(calf.status, "deceased");
    const listed = await alice.get("/api/farm/livestock");
    assert.equal(listed.body.livestock.find((row: { id: string }) => row.id === calf.id).status, "deceased");
  });

  it("registers up to three live calves from one calving event", async () => {
    const damId = await createDam(alice);
    const response = await calve(alice, damId, "2024-01-01", [
      { name: "Twin A", sex: "female", outcome: "alive" },
      { name: "Twin B", sex: "male", outcome: "alive" },
      { name: "Twin C", sex: "female", outcome: "alive" },
    ]);
    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.equal((database.db.prepare("SELECT COUNT(*) AS count FROM livestock WHERE dam_id = ?").get(damId) as { count: number }).count, 3);
    const firstCalf = database.db.prepare("SELECT tag_number FROM livestock WHERE dam_id = ? ORDER BY name LIMIT 1").get(damId) as { tag_number: string };
    assert.ok(firstCalf.tag_number);
    const dam = database.db.prepare("SELECT has_calved, category FROM livestock WHERE id = ?").get(damId) as { has_calved: number; category: string };
    assert.deepEqual(dam, { has_calved: 1, category: "cow" });

    const tooMany = await calve(alice, damId, "2024-08-01", [
      { name: "One", sex: "female", outcome: "alive" },
      { name: "Two", sex: "male", outcome: "alive" },
      { name: "Three", sex: "female", outcome: "alive" },
      { name: "Four", sex: "female", outcome: "alive" },
    ]);
    assert.equal(tooMany.status, 400);
  });

  it("rejects male, dead/sold, too-young, future-dated, and too-close calvings", async () => {
    const maleDam = await createDam(alice, { name: "Bull", sex: "male" });
    assert.equal((await calve(alice, maleDam)).status, 422);

    const deadDam = await createDam(alice, { name: "Dead Dam" });
    await alice.post("/api/farm/population-events").send({
      species: "cattle", targetId: deadDam, targetName: "Dead Dam",
      eventType: "death", count: 1, date: "2023-12-01",
    });
    assert.equal((await calve(alice, deadDam)).status, 422);

    const soldDam = await createDam(alice, { name: "Sold Dam" });
    await alice.post("/api/farm/population-events").send({
      species: "cattle", targetId: soldDam, targetName: "Sold Dam",
      eventType: "sale", count: 1, date: "2023-12-01",
    });
    assert.equal((await calve(alice, soldDam)).status, 422);

    const youngDam = await createDam(alice, { dateOfBirth: "2025-01-01", dateAdded: "2025-01-01" });
    assert.equal((await calve(alice, youngDam, "2025-12-01")).status, 422);

    const futureDam = await createDam(alice);
    assert.equal((await calve(alice, futureDam, offsetDate(today, 1))).status, 400);

    const intervalDam = await createDam(alice);
    assert.equal((await calve(alice, intervalDam, "2024-01-01")).status, 201);
    assert.equal((await calve(alice, intervalDam, "2024-05-29")).status, 422);
  });

  it("scopes calving to its owner and leaves another owner's animal unchanged", async () => {
    const damId = await createDam(alice);
    const response = await calve(bob, damId);
    assert.equal(response.status, 404);
    assert.equal((database.db.prepare("SELECT has_calved FROM livestock WHERE id = ?").get(damId) as { has_calved: number }).has_calved, 0);
    assert.equal((database.db.prepare("SELECT COUNT(*) AS count FROM calving_events WHERE dam_id = ?").get(damId) as { count: number }).count, 0);
  });
});

describe("date-aware milk eligibility and calving deletion", () => {
  it("rejects milk before the first calving and accepts milk on or after it", async () => {
    const manuallyFlagged = await createDam(alice, { hasCalved: true });
    const withoutHistory = await alice.post("/api/farm/production").send({
      type: "milk", quantity: 1, unit: "litres", date: today, targetId: manuallyFlagged,
    });
    assert.equal(withoutHistory.status, 422);

    const damId = await createDam(alice);
    assert.equal((await calve(alice, damId, "2024-02-01")).status, 201);

    const beforeCalving = await alice.post("/api/farm/production").send({
      type: "milk", quantity: 1, unit: "litres", date: "2024-01-31", targetId: damId,
    });
    assert.equal(beforeCalving.status, 422);
    const onCalvingDate = await alice.post("/api/farm/production").send({
      type: "milk", quantity: 1, unit: "litres", date: "2024-02-01", targetId: damId,
    });
    assert.equal(onCalvingDate.status, 201, JSON.stringify(onCalvingDate.body));
  });

  it("blocks deletion when later milk exists, otherwise derives the dam stage again", async () => {
    const damId = await createDam(alice);
    const event = await calve(alice, damId, "2024-02-01");
    assert.equal(event.status, 201, JSON.stringify(event.body));
    await alice.post("/api/farm/production").send({
      type: "milk", quantity: 1, unit: "litres", date: "2024-02-02", targetId: damId,
    });

    const blocked = await alice.delete(`/api/farm/calving_events/${event.body.id}`);
    assert.equal(blocked.status, 422);
    assert.match(blocked.body.error, /milk/i);

    database.db.prepare("DELETE FROM production WHERE target_id = ?").run(damId);
    const deleted = await alice.delete(`/api/farm/calving_events/${event.body.id}`);
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    const dam = database.db.prepare("SELECT has_calved, category FROM livestock WHERE id = ?").get(damId) as { has_calved: number; category: string };
    assert.equal(dam.has_calved, 0);
    assert.equal(dam.category, "heifer");
  });

  it("deletes an unreferenced calf and its birth ledger events with the calving", async () => {
    const damId = await createDam(alice);
    const event = await calve(alice, damId, "2024-02-01", [
      { name: "Unreferenced calf", sex: "male", outcome: "stillborn" },
    ]);
    assert.equal(event.status, 201, JSON.stringify(event.body));
    const calf = database.db.prepare("SELECT id FROM livestock WHERE dam_id = ?").get(damId) as { id: string };

    const deleted = await alice.delete(`/api/farm/calving_events/${event.body.id}`);
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.equal((database.db.prepare("SELECT COUNT(*) AS count FROM calving_events WHERE id = ?").get(event.body.id) as { count: number }).count, 0);
    assert.equal((database.db.prepare("SELECT COUNT(*) AS count FROM livestock WHERE id = ?").get(calf.id) as { count: number }).count, 0);
    assert.equal((database.db.prepare("SELECT COUNT(*) AS count FROM population_events WHERE target_id = ?").get(calf.id) as { count: number }).count, 0);
    const dam = database.db.prepare("SELECT has_calved, category FROM livestock WHERE id = ?").get(damId) as { has_calved: number; category: string };
    assert.deepEqual(dam, { has_calved: 0, category: "heifer" });
  });

  it("rejects calving deletion and lists every dependent record for its calf", async () => {
    const damId = await createDam(alice);
    const event = await calve(alice, damId, "2024-02-01", [
      { name: "Referenced calf", sex: "female", outcome: "alive" },
    ]);
    assert.equal(event.status, 201, JSON.stringify(event.body));
    const calf = database.db.prepare("SELECT id, name FROM livestock WHERE dam_id = ?").get(damId) as { id: string; name: string };

    database.db.prepare(
      `INSERT INTO production (id, owner_id, type, quantity, unit, date, target_id)
       VALUES ('dependent-production', ?, 'milk', 1, 'litres', '2024-02-02', ?)`
    ).run(aliceId, calf.id);
    database.db.prepare(
      `INSERT INTO feeding (id, owner_id, animal_type, feed_type, quantity, unit, date, group_name)
       VALUES ('dependent-feeding', ?, 'cattle', 'hay', 1, 'kg', '2024-02-02', ?)`
    ).run(aliceId, calf.name);
    database.db.prepare(
      `INSERT INTO vaccinations (id, owner_id, species, target_id, target_name, vaccine_name, date_due)
       VALUES ('dependent-vaccination', ?, 'cattle', ?, ?, 'test vaccine', '2024-02-02')`
    ).run(aliceId, calf.id, calf.name);
    database.db.prepare(
      `INSERT INTO population_events (id, owner_id, species, target_id, target_name, event_type, count, date, reason, notes)
       VALUES ('dependent-population', ?, 'cattle', ?, ?, 'death', 1, '2024-02-03', '', '')`
    ).run(aliceId, calf.id, calf.name);
    database.db.prepare(
      `INSERT INTO calving_events
       (id, owner_id, dam_id, dam_name, calf_id, calf_name, calf_sex, calf_ids, calving_date)
       VALUES ('dependent-calving', ?, ?, ?, '', '', 'female', '[]', '2024-02-03')`
    ).run(aliceId, calf.id, calf.name);

    const rejected = await alice.delete(`/api/farm/calving_events/${event.body.id}`);
    assert.equal(rejected.status, 422, JSON.stringify(rejected.body));
    assert.match(rejected.body.error, /production.*feeding.*vaccination.*population.*calving/i);
    assert.equal((database.db.prepare("SELECT COUNT(*) AS count FROM livestock WHERE id = ?").get(calf.id) as { count: number }).count, 1);
    assert.equal((database.db.prepare("SELECT COUNT(*) AS count FROM calving_events WHERE id = ?").get(event.body.id) as { count: number }).count, 1);
  });
});

describe("linked harvest accounting", () => {
  it("rolls back the harvest record if the population ledger write fails", async () => {
    const batchId = await createBatch(alice);
    database.db.exec(`
      CREATE TRIGGER reject_test_harvest_event
      BEFORE INSERT ON population_events
      WHEN NEW.target_id = '${batchId}'
      BEGIN SELECT RAISE(FAIL, 'forced harvest ledger failure'); END
    `);

    try {
      const response = await harvest(alice, batchId, "2025-01-01", 3);
      assert.equal(response.status, 500);
      assert.equal((database.db.prepare("SELECT COUNT(*) AS count FROM meat_production WHERE target_id = ?").get(batchId) as { count: number }).count, 0);
      assert.equal((database.db.prepare("SELECT COUNT(*) AS count FROM population_events WHERE target_id = ?").get(batchId) as { count: number }).count, 0);
      assert.equal((database.db.prepare("SELECT current_count FROM poultry_batches WHERE id = ?").get(batchId) as { current_count: number }).current_count, 20);
    } finally {
      database.db.exec("DROP TRIGGER reject_test_harvest_event");
    }
  });

  it("creates one linked event atomically and updates historical live counts", async () => {
    const batchId = await createBatch(alice);
    const response = await harvest(alice, batchId, "2025-01-01", 3);
    assert.equal(response.status, 201, JSON.stringify(response.body));

    const record = database.db.prepare("SELECT event_id FROM meat_production WHERE id = ?").get(response.body.id) as { event_id: string };
    assert.ok(record.event_id);
    assert.equal((database.db.prepare("SELECT COUNT(*) AS count FROM population_events WHERE id = ?").get(record.event_id) as { count: number }).count, 1);
    assert.equal((database.db.prepare("SELECT count FROM population_events WHERE id = ?").get(record.event_id) as { count: number }).count, 3);
    const event = database.db.prepare("SELECT id, event_type, count, date FROM population_events WHERE id = ?").get(record.event_id) as { id: string; event_type: "sale" | "death"; count: number; date: string };
    assert.equal(populationAtDate(20, [event], "2024-12-31"), 20);
    assert.equal(populationAtDate(20, [event], "2025-01-01"), 17);

    const population = await alice.get(`/api/farm/survivor-summary?species=poultry&targetId=${batchId}`);
    assert.equal(population.body.targets[0].survivors, 17);
  });

  it("rejects a harvest larger than the historical live count and a dead or sold batch", async () => {
    const batchId = await createBatch(alice, 2);
    assert.equal((await harvest(alice, batchId, "2025-01-01", 3)).status, 422);

    const laterLoss = await createBatch(alice, 5);
    await alice.post("/api/farm/population-events").send({
      species: "poultry", targetId: laterLoss, targetName: "Broiler",
      eventType: "death", count: 5, date: "2025-02-01",
    });
    assert.equal((await harvest(alice, laterLoss, "2025-01-01", 1)).status, 422);

    const sold = await createBatch(alice, 5);
    await alice.post("/api/farm/population-events").send({
      species: "poultry", targetId: sold, targetName: "Broiler",
      eventType: "sale", count: 5, date: "2025-01-01",
    });
    assert.equal((await harvest(alice, sold, "2025-02-01", 1)).status, 422);

    const dead = await createBatch(alice, 5);
    await alice.post("/api/farm/population-events").send({
      species: "poultry", targetId: dead, targetName: "Broiler",
      eventType: "death", count: 5, date: "2025-01-01",
    });
    assert.equal((await harvest(alice, dead, "2025-02-01", 1)).status, 422);
  });

  it("updates the linked ledger event with edits and deletes it with the record", async () => {
    const batchId = await createBatch(alice);
    const created = await harvest(alice, batchId, "2025-01-01", 3);
    assert.equal(created.status, 201, JSON.stringify(created.body));

    const updated = await alice.put(`/api/farm/meat_production/${created.body.id}`)
      .send({
        targetId: batchId, targetName: "Broiler", species: "poultry",
        date: "2025-02-01", countHarvested: 4, totalWeightKg: 8,
        averageWeightKg: 2, sellingPricePerKg: 10, totalRevenue: 80, destination: "sold",
      });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    const record = database.db.prepare("SELECT event_id FROM meat_production WHERE id = ?").get(created.body.id) as { event_id: string };
    const ledger = database.db.prepare("SELECT count, date FROM population_events WHERE id = ?").get(record.event_id) as { count: number; date: string };
    assert.deepEqual(ledger, { count: 4, date: "2025-02-01" });

    assert.equal((await alice.delete(`/api/farm/meat_production/${created.body.id}`)).status, 200);
    assert.equal((database.db.prepare("SELECT COUNT(*) AS count FROM population_events WHERE id = ?").get(record.event_id) as { count: number }).count, 0);
    const population = await alice.get(`/api/farm/survivor-summary?species=poultry&targetId=${batchId}`);
    assert.equal(population.body.targets[0].survivors, 20);
  });

  it("is idempotent for a retried request and does not apply duplicate population changes", async () => {
    const batchId = await createBatch(alice);
    const key = crypto.randomUUID();
    const first = await harvest(alice, batchId, "2025-01-01", 3, key);
    const retry = await harvest(alice, batchId, "2025-01-01", 3, key);
    assert.equal(first.status, 201);
    assert.equal(retry.status, 200);
    assert.equal(retry.body.id, first.body.id);
    assert.equal((database.db.prepare("SELECT COUNT(*) AS count FROM meat_production WHERE idempotency_key = ?").get(key) as { count: number }).count, 1);
    assert.equal((database.db.prepare("SELECT COUNT(*) AS count FROM population_events WHERE target_id = ?").get(batchId) as { count: number }).count, 1);
  });
});
