import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import request from "supertest";
import { FakeAi } from "./helpers.js";

const { createApp } = await import("../src/app.js");
const store = await import("../src/database.js");
const { sqliteStore } = await import("../src/sqliteStore.js");
const { hashPassword } = await import("../src/auth.js");
const { getNairobiToday } = await import("../src/age.js");

const PASSWORD = "Correct-horse-42";
const fakeAi = new FakeAi();
const app = createApp({ store: sqliteStore, ai: fakeAi });
const today = new Date().toISOString().slice(0, 10);

async function makeUser(email: string, role: "farmer" | "admin" = "farmer") {
  const id = crypto.randomUUID();
  store.createUser(id, email.split("@")[0], email, await hashPassword(PASSWORD), role);
  return id;
}

async function loginAgent(email: string) {
  const agent = request.agent(app);
  const res = await agent.post("/api/auth/login").send({ email, password: PASSWORD });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return agent;
}

let alice: ReturnType<typeof request.agent>;
let bob: ReturnType<typeof request.agent>;
let admin: ReturnType<typeof request.agent>;

function dateOffset(date: string, days: number): string {
  const result = new Date(`${date}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

before(async () => {
  await makeUser("alice@example.com");
  await makeUser("bob@example.com");
  await makeUser("admin@example.com", "admin");
  alice = await loginAgent("alice@example.com");
  bob = await loginAgent("bob@example.com");
  admin = await loginAgent("admin@example.com");
});

after(() => store.db.close());

describe("authentication", () => {
  it("sets an httpOnly, SameSite=Strict session cookie and does not return a token in the body", async () => {
    const res = await request(app).post("/api/auth/login").send({ email: "alice@example.com", password: PASSWORD });
    assert.equal(res.status, 200);
    assert.equal(res.body.token, undefined);
    assert.equal(res.body.user.email, "alice@example.com");
    assert.equal(res.body.user.password_hash, undefined);
    const cookie = String(res.headers["set-cookie"]);
    assert.match(cookie, /kagochi_session=/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
  });

  it("gives the same error for wrong password and unknown email", async () => {
    const wrong = await request(app).post("/api/auth/login").send({ email: "alice@example.com", password: "nope-nope-1" });
    const unknown = await request(app).post("/api/auth/login").send({ email: "ghost@example.com", password: "nope-nope-1" });
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    assert.deepEqual(wrong.body, unknown.body);
  });

  it("rejects protected endpoints without a session", async () => {
    for (const path of ["/api/auth/me", "/api/farm/poultry", "/api/admin/users"]) {
      const res = await request(app).get(path);
      assert.equal(res.status, 401, path);
    }
    const ai = await request(app).post("/api/farm-advice").send({});
    assert.equal(ai.status, 401);
  });

  it("rejects a forged session cookie", async () => {
    const res = await request(app).get("/api/auth/me").set("Cookie", "kagochi_session=eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.");
    assert.equal(res.status, 401);
  });

  it("logout revokes the session even if the old cookie is replayed", async () => {
    await makeUser("carol@example.com");
    const login = await request(app).post("/api/auth/login").send({ email: "carol@example.com", password: PASSWORD });
    const cookie = login.headers["set-cookie"] as unknown as string[];
    assert.equal((await request(app).get("/api/auth/me").set("Cookie", cookie)).status, 200);
    const out = await request(app).post("/api/auth/logout").set("Cookie", cookie);
    assert.equal(out.status, 200);
    assert.match(String(out.headers["set-cookie"]), /kagochi_session=;/);
    assert.equal((await request(app).get("/api/auth/me").set("Cookie", cookie)).status, 401);
  });

  it("self-registration is disabled by default", async () => {
    const res = await request(app)
      .post("/api/auth/register")
      .send({ name: "Eve", email: "eve@example.com", password: "Password1234" });
    assert.equal(res.status, 403);
    assert.equal(store.findUserByEmail("eve@example.com"), undefined);
  });

  it("the Google sign-in endpoint requires a credential", async () => {
    const res = await request(app).post("/api/auth/google").send({});
    // Without a credential the endpoint returns 400 (bad request), not 404
    assert.equal(res.status, 400);
  });

  it("rejects state-changing requests from other origins", async () => {
    const res = await alice
      .post("/api/farm/expenses")
      .set("Origin", "https://evil.example")
      .send({ category: "Feed", description: "x", amount: 1, date: today });
    assert.equal(res.status, 403);
  });
});

describe("farm records", () => {
  it("creates, lists, updates and deletes a poultry batch", async () => {
    const body = { breed: "Kienyeji", purpose: "Layers", initialCount: 100, currentCount: 100, ageWeeks: 20, dateAdded: today };
    const created = await alice.post("/api/farm/poultry").send(body);
    assert.equal(created.status, 201);
    const id = created.body.id;

    const list = await alice.get("/api/farm/poultry");
    assert.equal(list.body.poultry.length, 1);
    assert.equal(list.body.poultry[0].current_count, 100);
    assert.equal(list.body.poultry[0].owner_id, undefined);

    const updated = await alice.put(`/api/farm/poultry/${id}`).send({ ...body, currentCount: 100 });
    assert.equal(updated.status, 200);
    assert.equal((await alice.get("/api/farm/poultry")).body.poultry[0].current_count, 100);

    assert.equal((await alice.delete(`/api/farm/poultry/${id}`)).status, 200);
    assert.equal((await alice.get("/api/farm/poultry")).body.poultry.length, 0);
  });

  it("enforces owner-scoped production eligibility for batches while retaining group records", async () => {
    const juvenile = await alice.post("/api/farm/poultry").send({
      breed: "Layer", purpose: "Layers", initialCount: 20, currentCount: 20,
      ageWeeks: 1, hatchDate: today, dateAdded: today,
    });
    assert.equal(juvenile.status, 201, JSON.stringify(juvenile.body));
    const blocked = await alice.post("/api/farm/production").send({
      type: "eggs", quantity: 1, unit: "trays", date: today, targetId: juvenile.body.id,
    });
    assert.equal(blocked.status, 422);
    assert.match(blocked.body.error, /Hatch date|stage/i);

    const adult = await alice.post("/api/farm/poultry").send({
      breed: "Layer", purpose: "Layers", initialCount: 20, currentCount: 20,
      ageWeeks: 100, hatchDate: "2025-01-01", dateAdded: today,
    });
    assert.equal(adult.status, 201, JSON.stringify(adult.body));
    const accepted = await alice.post("/api/farm/production").send({
      type: "eggs", quantity: 1, unit: "trays", date: today, targetId: adult.body.id,
    });
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body));

    const crossOwner = await bob.post("/api/farm/production").send({
      type: "eggs", quantity: 1, unit: "trays", date: today, targetId: adult.body.id,
    });
    assert.equal(crossOwner.status, 422);
    assert.match(crossOwner.body.error, /not found/i);
  });

  it("enforces cattle milk eligibility using calving, sex, and owner-scoped animal data", async () => {
    const heifer = await alice.post("/api/farm/livestock").send({
      name: "Young Heifer", type: "Cattle", breed: "Friesian", sex: "female",
      ageYears: 3, dateOfBirth: "2023-01-01", dateAdded: today, hasCalved: false,
    });
    assert.equal(heifer.status, 201, JSON.stringify(heifer.body));
    const denied = await alice.post("/api/farm/production").send({
      type: "milk", quantity: 1, unit: "litres", date: today, targetId: heifer.body.id,
    });
    assert.equal(denied.status, 422);
    assert.match(denied.body.error, /calved|eligible|heifer/i);

    const cow = await alice.post("/api/farm/livestock").send({
      name: "Mature Cow", type: "Cattle", breed: "Friesian", sex: "female",
      ageYears: 3, dateOfBirth: "2023-01-01", dateAdded: today,
    });
    assert.equal(cow.status, 201, JSON.stringify(cow.body));
    const calving = await alice.post("/api/farm/calving_events").send({
      damId: cow.body.id,
      damName: "Mature Cow",
      calvingDate: today,
    });
    assert.equal(calving.status, 201, JSON.stringify(calving.body));
    const accepted = await alice.post("/api/farm/production").send({
      type: "milk", quantity: 1, unit: "litres", date: today, targetId: cow.body.id,
    });
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
  });

  it("uses confirmed calving history for milk eligibility and preserves unknown first-calving dates", async () => {
    const confirmed = await alice.post("/api/farm/livestock").send({
      name: "Confirmed Cow", type: "Cattle", breed: "Friesian", sex: "female",
      ageYears: 4, dateOfBirth: "2022-01-01", dateAdded: today,
    });
    assert.equal(confirmed.status, 201, JSON.stringify(confirmed.body));

    const saved = await alice.post("/api/farm/livestock/confirm-calvings").send({
      confirmations: [{ livestockId: confirmed.body.id, priorCalvings: 2, firstCalvedOn: "2024-06-01" }],
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));

    const allowed = await alice.post("/api/farm/production").send({
      type: "milk", quantity: 1, unit: "litres", date: "2024-06-01", targetId: confirmed.body.id,
    });
    assert.equal(allowed.status, 201, JSON.stringify(allowed.body));
    const beforeFirstCalving = await alice.post("/api/farm/production").send({
      type: "milk", quantity: 1, unit: "litres", date: "2024-05-31", targetId: confirmed.body.id,
    });
    assert.equal(beforeFirstCalving.status, 422);
    assert.match(beforeFirstCalving.body.error, /first calving|calving date/i);

    const earlierRecordedCalving = await alice.post("/api/farm/calving_events").send({
      damId: confirmed.body.id,
      damName: "Confirmed Cow",
      calvingDate: "2024-01-01",
    });
    assert.equal(earlierRecordedCalving.status, 201, JSON.stringify(earlierRecordedCalving.body));
    const milkAfterRecordedCalving = await alice.post("/api/farm/production").send({
      type: "milk", quantity: 1, unit: "litres", date: "2024-03-01", targetId: confirmed.body.id,
    });
    assert.equal(milkAfterRecordedCalving.status, 201, JSON.stringify(milkAfterRecordedCalving.body));

    const unknownDateCow = await alice.post("/api/farm/livestock").send({
      name: "Unknown First Calving", type: "Cattle", breed: "Ayrshire", sex: "female",
      ageYears: 4, dateOfBirth: "2022-01-01", dateAdded: today,
    });
    assert.equal(unknownDateCow.status, 201, JSON.stringify(unknownDateCow.body));
    const unknownDateConfirmation = await alice.post("/api/farm/livestock/confirm-calvings").send({
      confirmations: [{ livestockId: unknownDateCow.body.id, priorCalvings: 1 }],
    });
    assert.equal(unknownDateConfirmation.status, 200, JSON.stringify(unknownDateConfirmation.body));
    const legacyMilk = await alice.post("/api/farm/production").send({
      type: "milk", quantity: 1, unit: "litres", date: "2024-01-01", targetId: unknownDateCow.body.id,
    });
    assert.equal(legacyMilk.status, 201, JSON.stringify(legacyMilk.body));
  });

  it("scopes cow confirmations to the owner, audits them, and applies bulk confirmations atomically", async () => {
    const first = await alice.post("/api/farm/livestock").send({
      name: "Bulk Cow One", type: "Cattle", breed: "Friesian", sex: "female",
      ageYears: 4, dateOfBirth: "2022-01-01", dateAdded: today,
    });
    const second = await alice.post("/api/farm/livestock").send({
      name: "Bulk Cow Two", type: "Cattle", breed: "Jersey", sex: "female",
      ageYears: 4, dateOfBirth: "2022-01-01", dateAdded: today,
    });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(second.status, 201, JSON.stringify(second.body));

    const foreign = await bob.post("/api/farm/livestock/confirm-calvings").send({
      confirmations: [{ livestockId: first.body.id, priorCalvings: 1 }],
    });
    assert.equal(foreign.status, 404);
    assert.equal(
      Number((store.db.prepare("SELECT prior_calvings FROM livestock WHERE id = ?").get(first.body.id) as { prior_calvings: number }).prior_calvings),
      0,
    );

    const partial = await alice.post("/api/farm/livestock/confirm-calvings").send({
      confirmations: [
        { livestockId: first.body.id, priorCalvings: 2 },
        { livestockId: "missing-livestock-id", priorCalvings: 1 },
      ],
    });
    assert.equal(partial.status, 404);
    assert.equal(
      Number((store.db.prepare("SELECT prior_calvings FROM livestock WHERE id = ?").get(first.body.id) as { prior_calvings: number }).prior_calvings),
      0,
    );
    const ownerId = (store.db.prepare("SELECT owner_id FROM livestock WHERE id = ?").get(first.body.id) as { owner_id: string }).owner_id;
    assert.equal(
      Number((store.db.prepare("SELECT COUNT(*) AS count FROM event_audit_log WHERE owner_id = ? AND event_id = ?").get(
        ownerId,
        first.body.id,
      ) as { count: number }).count),
      0,
    );

    const saved = await alice.post("/api/farm/livestock/confirm-calvings").send({
      confirmations: [
        { livestockId: first.body.id, priorCalvings: 2 },
        { livestockId: second.body.id, priorCalvings: 1, firstCalvedOn: "2024-01-01" },
      ],
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(
      Number((store.db.prepare("SELECT COUNT(*) AS count FROM event_audit_log WHERE owner_id = ? AND event_id = ?").get(
        ownerId,
        first.body.id,
      ) as { count: number }).count),
      1,
    );
  });

  it("validates and owner-scopes cattle and batch weight records", async () => {
    const bull = await alice.post("/api/farm/livestock").send({
      name: "Weight Test Bull", type: "Cattle", breed: "Boran", sex: "male",
      ageYears: 2, dateOfBirth: "2024-01-01", dateAdded: today,
    });
    const batch = await alice.post("/api/farm/poultry").send({
      breed: "Broiler", purpose: "Broiler", initialCount: 20, currentCount: 20,
      hatchDate: today, ageWeeks: 1, dateAdded: today,
    });
    assert.equal(bull.status, 201, JSON.stringify(bull.body));
    assert.equal(batch.status, 201, JSON.stringify(batch.body));

    const invalid = await alice.post("/api/farm/weight_records").send({
      targetType: "cattle", targetId: bull.body.id, date: today, weightKg: 0, sampleSize: 1,
    });
    assert.equal(invalid.status, 400);

    const recorded = await alice.post("/api/farm/weight_records").send({
      targetType: "cattle", targetId: bull.body.id, date: today, weightKg: 420.5, sampleSize: 1, notes: "Market check",
    });
    assert.equal(recorded.status, 201, JSON.stringify(recorded.body));
    const poultryWeight = await alice.post("/api/farm/weight_records").send({
      targetType: "poultry", targetId: batch.body.id, date: today, weightKg: 1.4, sampleSize: 5,
    });
    assert.equal(poultryWeight.status, 201, JSON.stringify(poultryWeight.body));

    const foreign = await bob.post("/api/farm/weight_records").send({
      targetType: "cattle", targetId: bull.body.id, date: today, weightKg: 430, sampleSize: 1,
    });
    assert.equal(foreign.status, 404);
  });

  it("harvests one bull once and blocks later animal records", async () => {
    const bull = await alice.post("/api/farm/livestock").send({
      name: "Harvest Bull", type: "Cattle", breed: "Boran", sex: "male",
      ageYears: 3, dateOfBirth: "2023-01-01", dateAdded: today,
    });
    assert.equal(bull.status, 201, JSON.stringify(bull.body));
    const harvest = {
      targetId: bull.body.id, targetName: "Harvest Bull", species: "cattle",
      date: today, countHarvested: 1, totalWeightKg: 380, averageWeightKg: 380,
      sellingPricePerKg: 800, totalRevenue: 304000, destination: "sold",
    };
    const key = `bull-harvest-${crypto.randomUUID()}`;
    const recorded = await alice.post("/api/farm/meat_production").set("Idempotency-Key", key).send(harvest);
    assert.equal(recorded.status, 201, JSON.stringify(recorded.body));
    const replay = await alice.post("/api/farm/meat_production").set("Idempotency-Key", key).send(harvest);
    assert.equal(replay.status, 200);
    assert.equal(
      Number((store.db.prepare("SELECT COUNT(*) AS count FROM population_events WHERE owner_id = (SELECT owner_id FROM livestock WHERE id = ?) AND target_id = ? AND event_type = 'sale'").get(
        bull.body.id,
        bull.body.id,
      ) as { count: number }).count),
      1,
    );
    const listed = await alice.get("/api/farm/livestock");
    assert.equal(listed.body.livestock.find((animal: { id: string }) => animal.id === bull.body.id).stageLabel, "Sold");

    const laterWeight = await alice.post("/api/farm/weight_records").send({
      targetType: "cattle", targetId: bull.body.id, date: today, weightKg: 390, sampleSize: 1,
    });
    assert.equal(laterWeight.status, 422);
  });

  it("records sale income atomically with a retry-safe harvest and keeps edits/deletes in sync", async () => {
    const batch = await alice.post("/api/farm/poultry").send({
      breed: "Broiler", purpose: "Broiler", initialCount: 20, currentCount: 20,
      hatchDate: "2026-01-01", ageWeeks: 52, dateAdded: today,
    });
    assert.equal(batch.status, 201, JSON.stringify(batch.body));
    const idempotencyKey = `income-harvest-${crypto.randomUUID()}`;
    const harvestInput = {
      targetId: batch.body.id, targetName: "Broiler", species: "poultry",
      date: today, countHarvested: 1, totalWeightKg: 2, averageWeightKg: 2,
      sellingPricePerKg: 50, totalRevenue: 100, destination: "sold", recordIncome: true,
    };
    const saved = await alice.post("/api/farm/meat_production")
      .set("Idempotency-Key", idempotencyKey)
      .send(harvestInput);
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    const replay = await alice.post("/api/farm/meat_production")
      .set("Idempotency-Key", idempotencyKey)
      .send(harvestInput);
    assert.equal(replay.status, 200);
    let income = store.db.prepare("SELECT id, amount FROM income WHERE id = (SELECT income_id FROM meat_production WHERE id = ?)").get(saved.body.id) as { id: string; amount: number };
    assert.equal(Number(income.amount), 100);

    const updated = await alice.put(`/api/farm/meat_production/${saved.body.id}`).send({
      ...harvestInput, countHarvested: 1, totalWeightKg: 3, averageWeightKg: 3,
      sellingPricePerKg: 60, totalRevenue: 180,
    });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    income = store.db.prepare("SELECT id, amount FROM income WHERE id = (SELECT income_id FROM meat_production WHERE id = ?)").get(saved.body.id) as { id: string; amount: number };
    assert.equal(Number(income.amount), 180);
    assert.equal((await alice.delete(`/api/farm/meat_production/${saved.body.id}`)).status, 200);
    assert.equal(Number((store.db.prepare("SELECT COUNT(*) AS count FROM income WHERE id = ?").get(income.id) as { count: number }).count), 0);
  });

  it("rejects invalid population, survivor, and mortality query parameters", async () => {
    const invalidPopulationEvents = await alice.get("/api/farm/population-events?species=sheep");
    assert.equal(invalidPopulationEvents.status, 400);
    assert.ok(invalidPopulationEvents.body.details.length > 0);

    const invalidSurvivors = await alice.get(`/api/farm/survivor-summary?targetId=${"x".repeat(101)}`);
    assert.equal(invalidSurvivors.status, 400);
    assert.ok(invalidSurvivors.body.details.length > 0);

    const invalidMortalityDate = await alice.get("/api/farm/mortality-summary?from=2026-02-30");
    assert.equal(invalidMortalityDate.status, 400);
    assert.ok(invalidMortalityDate.body.details.length > 0);

    const invalidMortalityPeriod = await alice.get("/api/farm/mortality-summary?period=fortnightly");
    assert.equal(invalidMortalityPeriod.status, 400);
    assert.ok(invalidMortalityPeriod.body.details.length > 0);
  });

  it("treats population events as the ledger and recalculates snapshots on undo/delete", async () => {
    const batch = await alice.post("/api/farm/poultry").send({
      breed: "Ledger flock", purpose: "Layers", initialCount: 20, currentCount: 20,
      ageWeeks: 30, dateAdded: today,
    });
    assert.equal(batch.status, 201);
    const event = await alice.post("/api/farm/population-events").send({
      species: "poultry", targetId: batch.body.id, targetName: "Ledger flock",
      eventType: "death", count: 3, date: today,
    });
    assert.equal(event.status, 201, JSON.stringify(event.body));
    assert.equal((await alice.get("/api/farm/poultry")).body.poultry[0].current_count, 17);
    const summary = await alice.get(`/api/farm/survivor-summary?species=poultry&targetId=${batch.body.id}`);
    assert.equal(summary.body.targets[0].survivors, 17);

    const blockedDelete = await alice.delete(`/api/farm/poultry/${batch.body.id}`);
    assert.equal(blockedDelete.status, 409);
    const undo = await alice.post(`/api/farm/population-events/${event.body.id}/undo`);
    assert.equal(undo.status, 200);
    assert.equal((await alice.get("/api/farm/poultry")).body.poultry[0].current_count, 20);
  });

  it("keeps tomorrow's population events out of current projections across farm views", async () => {
    const todayNairobi = getNairobiToday();
    const tomorrowNairobi = dateOffset(todayNairobi, 1);
    const yesterdayNairobi = dateOffset(todayNairobi, -1);
    const batch = await alice.post("/api/farm/poultry").send({
      breed: "Future event flock", purpose: "Layers", initialCount: 20, currentCount: 20,
      hatchDate: "2025-01-01", dateAdded: yesterdayNairobi,
    });
    assert.equal(batch.status, 201, JSON.stringify(batch.body));
    const cow = await alice.post("/api/farm/livestock").send({
      name: "Future sale cow", type: "Cattle", breed: "Friesian", sex: "female",
      ageYears: 3, dateOfBirth: "2023-01-01", dateAdded: yesterdayNairobi,
    });
    assert.equal(cow.status, 201, JSON.stringify(cow.body));

    const baselineDashboard = await alice.get(`/api/farm/summary?days=1&to=${todayNairobi}`);
    const baselinePoultry = await alice.get("/api/farm/poultry");
    const baselineLivestock = await alice.get("/api/farm/livestock");
    const baselineSurvivors = await alice.get("/api/farm/survivor-summary");
    const baselinePopulation = baselineDashboard.body.summary.population;

    const ownerId = store.findUserByEmail("alice@example.com")!.id;
    store.createPopulationEvent(crypto.randomUUID(), ownerId, {
      species: "poultry", target_id: batch.body.id, target_name: "Future event flock",
      event_type: "death", count: 3, date: tomorrowNairobi, reason: "", notes: "",
    });
    store.createPopulationEvent(crypto.randomUUID(), ownerId, {
      species: "cattle", target_id: cow.body.id, target_name: "Future sale cow",
      event_type: "sale", count: 1, date: tomorrowNairobi, reason: "", notes: "",
    });

    const dashboard = await alice.get(`/api/farm/summary?days=1&to=${todayNairobi}`);
    const poultry = await alice.get("/api/farm/poultry");
    const livestock = await alice.get("/api/farm/livestock");
    const survivors = await alice.get("/api/farm/survivor-summary");
    const mortality = await alice.get(`/api/farm/mortality-summary?from=${todayNairobi}&to=${todayNairobi}&species=poultry&targetId=${batch.body.id}`);
    const assistant = await alice.post("/api/farm-chat").send({
      question: "How many poultry birds are alive today?",
      periodDays: 1,
    });

    const dashboardPopulation = dashboard.body.summary.population;
    assert.equal(dashboardPopulation.poultry.currentBirds, baselinePopulation.poultry.currentBirds);
    assert.equal(dashboardPopulation.livestock.animalCount, baselinePopulation.livestock.animalCount);
    assert.equal(poultry.body.poultry.find((row: { id: string }) => row.id === batch.body.id).current_count, 20);
    assert.equal(livestock.body.livestock.find((row: { id: string }) => row.id === cow.body.id).status, "active");
    assert.equal(baselinePoultry.body.poultry.find((row: { id: string }) => row.id === batch.body.id).current_count, 20);
    assert.equal(baselineLivestock.body.livestock.find((row: { id: string }) => row.id === cow.body.id).status, "active");
    assert.equal(survivors.body.totalPoultryBirds, baselineSurvivors.body.totalPoultryBirds);
    assert.equal(survivors.body.totalLivestockAnimals, baselineSurvivors.body.totalLivestockAnimals);
    assert.equal(survivors.body.targets.find((target: { targetId: string }) => target.targetId === batch.body.id).survivors, 20);
    assert.equal(survivors.body.targets.find((target: { targetId: string }) => target.targetId === cow.body.id).survivors, 1);
    assert.equal(mortality.body.series[0].startPopulation, 20);
    assert.equal(mortality.body.series[0].deaths, 0);
    assert.equal(assistant.body.answer, `Current poultry: ${baselinePopulation.poultry.currentBirds}. Active livestock: ${baselinePopulation.livestock.animalCount}.`);
  });

  it("rejects a new population event dated after today in Nairobi", async () => {
    const todayNairobi = getNairobiToday();
    const batch = await alice.post("/api/farm/poultry").send({
      breed: "Future validation flock", purpose: "Layers", initialCount: 10, currentCount: 10,
      hatchDate: "2025-01-01", dateAdded: todayNairobi,
    });
    assert.equal(batch.status, 201, JSON.stringify(batch.body));

    const tomorrowEvent = await alice.post("/api/farm/population-events").send({
      species: "poultry", targetId: batch.body.id, targetName: "Future validation flock",
      eventType: "death", count: 1, date: dateOffset(todayNairobi, 1),
    });
    assert.equal(tomorrowEvent.status, 400);
    assert.ok(tomorrowEvent.body.details.some((detail: { field: string | null }) => detail.field === "date"));
  });

  it("rejects direct poultry-count edits, invalid targets, and event histories that go negative", async () => {
    const batch = await alice.post("/api/farm/poultry").send({
      breed: "Protected flock", purpose: "Layers", initialCount: 20, currentCount: 20,
      ageWeeks: 30, dateAdded: today,
    });
    assert.equal(batch.status, 201);
    const ownerId = store.findUserByEmail("alice@example.com")!.id;
    store.db.prepare("UPDATE poultry_batches SET current_count = 19 WHERE id = ? AND owner_id = ?").run(batch.body.id, ownerId);
    const needsBackfill = await alice.post("/api/farm/population-events").send({
      species: "poultry", targetId: batch.body.id, targetName: "Protected flock",
      eventType: "death", count: 1, date: today,
    });
    assert.equal(needsBackfill.status, 409);
    await sqliteStore.createPopulationEvent(crypto.randomUUID(), ownerId, {
      species: "poultry", target_id: batch.body.id, target_name: "Protected flock",
      event_type: "death", count: 1, date: today,
      reason: "Backfill test", notes: "Explicitly classified in test",
    }, { allowSnapshotReconciliation: true });
    assert.equal((await alice.get("/api/farm/poultry")).body.poultry.find((row: { id: string }) => row.id === batch.body.id).current_count, 19);
    const appliedEvent = (await sqliteStore.listPopulationEvents(ownerId, "poultry", batch.body.id))[0];
    assert.equal((await sqliteStore.deletePopulationEvent(appliedEvent.id, ownerId, "undo")).changes, 1);
    assert.equal((await alice.get("/api/farm/poultry")).body.poultry.find((row: { id: string }) => row.id === batch.body.id).current_count, 20);

    const directEdit = await alice.put(`/api/farm/poultry/${batch.body.id}`).send({
      breed: "Protected flock", purpose: "Layers", initialCount: 20, currentCount: 19,
      ageWeeks: 30, dateAdded: today,
    });
    assert.equal(directEdit.status, 409);

    const untrackedCreate = await alice.post("/api/farm/poultry").send({
      breed: "Untracked flock", purpose: "Layers", initialCount: 20, currentCount: 19,
      ageWeeks: 30, dateAdded: today,
    });
    assert.equal(untrackedCreate.status, 400);

    const unknownTarget = await alice.post("/api/farm/population-events").send({
      species: "poultry", targetId: "not-owned", targetName: "Unknown",
      eventType: "death", count: 1, date: today,
    });
    assert.equal(unknownTarget.status, 404);

    const add = await alice.post("/api/farm/population-events").send({
      species: "poultry", targetId: batch.body.id, targetName: "Protected flock",
      eventType: "addition", count: 5, date: today,
    });
    assert.equal(add.status, 201);
    const death = await alice.post("/api/farm/population-events").send({
      species: "poultry", targetId: batch.body.id, targetName: "Protected flock",
      eventType: "death", count: 24, date: today,
    });
    assert.equal(death.status, 201);
    const unsafeUndo = await alice.delete(`/api/farm/population-events/${add.body.id}`);
    assert.equal(unsafeUndo.status, 409);
  });

  it("derives cattle active status from ledger sales and restores it when the event is undone", async () => {
    const animal = await alice.post("/api/farm/livestock").send({
      name: "Ledger cow", type: "Cattle", breed: "Jersey", ageYears: 3,
      dateOfBirth: "2023-01-01", dateAdded: today, sex: "female",
    });
    assert.equal(animal.status, 201);
    const directStatusChange = await alice.put(`/api/farm/livestock/${animal.body.id}`).send({
      name: "Ledger cow", type: "Cattle", breed: "Jersey", ageYears: 3,
      dateOfBirth: "2023-01-01", dateAdded: today, sex: "female", status: "sold",
    });
    assert.equal(directStatusChange.status, 400);
    const sale = await alice.post("/api/farm/population-events").send({
      species: "cattle", targetId: animal.body.id, targetName: "Ledger cow",
      eventType: "sale", count: 1, date: today,
    });
    assert.equal(sale.status, 201, JSON.stringify(sale.body));
    assert.equal((await alice.get("/api/farm/livestock")).body.livestock[0].status, "sold");
    const soldSummary = await alice.get(`/api/farm/survivor-summary?species=cattle&targetId=${animal.body.id}`);
    assert.equal(soldSummary.body.targets.find((target: { targetId: string }) => target.targetId === animal.body.id).survivors, 0);
    assert.equal((await alice.post(`/api/farm/population-events/${sale.body.id}/undo`)).status, 200);
    assert.equal((await alice.get("/api/farm/livestock")).body.livestock[0].status, "active");
  });

  it("stores a full ISO timestamp as a YYYY-MM-DD date", async () => {
    const res = await alice
      .post("/api/farm/livestock")
      .send({ name: "Daisy", type: "Cow", breed: "Friesian", ageYears: 3, dateAdded: new Date().toISOString() });
    assert.equal(res.status, 201);
    const rows = (await alice.get("/api/farm/livestock")).body.livestock;
    assert.equal(rows[0].date_added, today);
  });

  it("users cannot read, update or delete another user's records", async () => {
    const created = await alice.post("/api/farm/expenses").send({ category: "Feed", description: "Layers mash", amount: 3200, date: today });
    const id = created.body.id;
    assert.equal((await bob.get("/api/farm/expenses")).body.expenses.length, 0);
    const update = await bob.put(`/api/farm/expenses/${id}`).send({ category: "Feed", description: "hacked", amount: 1, date: today });
    assert.equal(update.status, 404);
    assert.equal((await bob.delete(`/api/farm/expenses/${id}`)).status, 404);
    const aliceRows = (await alice.get("/api/farm/expenses")).body.expenses;
    assert.equal(aliceRows[0].description, "Layers mash");
  });

  const invalid: [string, string, Record<string, unknown>][] = [
    ["poultry", "current count above initial", { breed: "A", purpose: "Layers", initialCount: 10, currentCount: 11, ageWeeks: 1, dateAdded: today }],
    ["poultry", "negative count", { breed: "A", purpose: "Layers", initialCount: 10, currentCount: -1, ageWeeks: 1, dateAdded: today }],
    ["production", "milk in pieces", { type: "milk", quantity: 5, unit: "pieces", date: today }],
    ["production", "unknown type", { type: "wool", quantity: 5, unit: "kg", date: today }],
    ["production", "zero quantity", { type: "eggs", quantity: 0, unit: "pieces", date: today }],
    ["feeding", "unknown unit", { animalType: "Poultry", feedType: "Mash", quantity: 5, unit: "sacks", date: today }],
    ["expenses", "future date", { category: "Feed", description: "x", amount: 10, date: "2999-01-01" }],
    ["expenses", "impossible date", { category: "Feed", description: "x", amount: 10, date: "2026-02-30" }],
    ["expenses", "amount as text", { category: "Feed", description: "x", amount: "10", date: today }],
    ["expenses", "empty description", { category: "Feed", description: "  ", amount: 10, date: today }],
  ];
  for (const [resource, name, body] of invalid) {
    it(`rejects invalid ${resource}: ${name}`, async () => {
      const res = await alice.post(`/api/farm/${resource}`).send(body);
      assert.equal(res.status, 400);
      assert.ok(Array.isArray(res.body.details) && res.body.details.length > 0);
    });
  }

  it("returns a JSON error (not a stack trace) for malformed JSON", async () => {
    const res = await alice.post("/api/farm/expenses").set("Content-Type", "application/json").send("{bad json");
    assert.equal(res.status, 400);
    assert.equal(res.body.error, "Request body must be valid JSON.");
    assert.doesNotMatch(res.text, /at .*\.ts/);
  });
});

describe("analytics endpoint", () => {
  it("requires login and validates the period", async () => {
    assert.equal((await request(app).get("/api/farm/summary")).status, 401);
    assert.equal((await alice.get("/api/farm/summary?days=0")).status, 400);
    assert.equal((await alice.get("/api/farm/summary?days=30&to=2026-02-30")).status, 400);
  });

  it("returns a summary of the user's own records for the period", async () => {
    const res = await alice.get("/api/farm/summary?days=7");
    assert.equal(res.status, 200);
    assert.equal(res.body.summary.period.days, 7);
    assert.equal(res.body.summary.period.to, today);
    assert.equal(res.body.summary.expenses.total, 3200); // Alice's single expense from the farm-records tests
    assert.ok(Array.isArray(res.body.summary.rules));
  });
});

describe("admin authorization", () => {
  it("a farmer cannot list, edit or delete users", async () => {
    assert.equal((await alice.get("/api/admin/users")).status, 403);
    const bobId = store.findUserByEmail("bob@example.com")!.id;
    assert.equal((await alice.put(`/api/admin/users/${bobId}`).send({ name: "Bob", email: "bob@example.com", role: "admin" })).status, 403);
    assert.equal((await alice.delete(`/api/admin/users/${bobId}`)).status, 403);
    assert.ok(store.findUserByEmail("bob@example.com"));
  });

  it("an admin can list users without password hashes", async () => {
    const res = await admin.get("/api/admin/users");
    assert.equal(res.status, 200);
    assert.ok(res.body.users.length >= 3);
    assert.ok(res.body.users.every((u: Record<string, unknown>) => !("password_hash" in u)));
  });

  it("an admin can create an account that can then log in", async () => {
    const res = await admin.post("/api/admin/users").send({ name: "Dan", email: "dan@example.com", password: PASSWORD, role: "farmer" });
    assert.equal(res.status, 201);
    await loginAgent("dan@example.com");
  });

  it("the last admin cannot demote or delete themselves", async () => {
    const adminId = store.findUserByEmail("admin@example.com")!.id;
    assert.equal((await admin.put(`/api/admin/users/${adminId}`).send({ name: "Admin", email: "admin@example.com", role: "farmer" })).status, 409);
    assert.equal((await admin.delete(`/api/admin/users/${adminId}`)).status, 409);
  });
});

describe("AI advisor", () => {
  it("builds the prompt from the logged-in user's own records, without ids", async () => {
    await bob.post("/api/farm/production").send({ type: "eggs", quantity: 240, unit: "pieces", date: today });
    fakeAi.prompts = [];
    const res = await bob.post("/api/farm-advice").send({ farmData: { poultry: [{ breed: "INJECTED" }] } });
    assert.equal(res.status, 200);
    assert.equal(res.body.fallback, false);
    const prompt = fakeAi.prompts[0];
    assert.match(prompt, /240/);
    assert.doesNotMatch(prompt, /INJECTED/);
    assert.doesNotMatch(prompt, /Layers mash/); // Alice's data
    const bobId = store.findUserByEmail("bob@example.com")!.id;
    assert.ok(!prompt.includes(bobId));
    assert.doesNotMatch(prompt, /bob@example\.com/);
  });

  it("validates chat questions", async () => {
    assert.equal((await bob.post("/api/farm-chat").send({ question: "" })).status, 400);
    assert.equal((await bob.post("/api/farm-chat").send({ question: "x".repeat(1001) })).status, 400);
  });

  it("answers a simple expense question deterministically without AI", async () => {
    const res = await bob.post("/api/farm-chat").send({ question: "Which expenses were highest?", periodDays: 1 });
    assert.equal(res.status, 200);
    assert.equal(res.body.fallback, false);
    assert.equal(res.body.provider, "database");
    assert.equal(res.body.intent, "expenses");
    assert.ok(typeof res.body.answer === "string" && res.body.answer.length > 0);
    assert.doesNotMatch(res.body.answer, /[*#`]/);
  });

  it("returns a database fallback answer when all AI providers fail", async () => {
    const res = await bob.post("/api/farm-chat").send({ question: "How are my hens doing?" });
    assert.equal(res.status, 200);
    assert.equal(res.body.fallback, true);
    assert.equal(res.body.provider, "database");
    assert.ok(typeof res.body.answer === "string" && res.body.answer.length > 0);
  });

  it("returns 503 with fallback when no AI key is configured", async () => {
    const noAiApp = createApp({ store: sqliteStore, ai: null });
    const agent = request.agent(noAiApp);
    await agent.post("/api/auth/login").send({ email: "bob@example.com", password: PASSWORD });
    const res = await agent.post("/api/farm-advice").send({});
    assert.equal(res.status, 503);
    assert.equal(res.body.fallback, true);
  });
});

describe("rate limiting", () => {
  it("blocks repeated failed logins with 429", async () => {
    const limitedApp = createApp({ store: sqliteStore, ai: null });
    let last = 0;
    for (let i = 0; i < 11; i++) {
      last = (await request(limitedApp).post("/api/auth/login").send({ email: "alice@example.com", password: "wrong-pass-1" })).status;
    }
    assert.equal(last, 429);
  });
});
