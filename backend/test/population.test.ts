import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getNairobiToday } from "../src/age.js";
import { buildPopulationBackfillPlan, hasNonNegativePopulation, livestockStatusFromEvents, populationAtDate } from "../src/population.js";
import type { PopulationEventRow } from "../src/store.js";

const event = (id: string, event_type: PopulationEventRow["event_type"], count: number, date: string): PopulationEventRow => ({
  id, owner_id: "owner", species: "poultry", target_id: "batch", target_name: "Flock",
  event_type, count, date, reason: "", notes: "",
});

function dateOffset(date: string, days: number): string {
  const result = new Date(`${date}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

describe("event-sourced population calculations and safe migration planning", () => {
  it("does not apply tomorrow's sale or death to today's poultry count", () => {
    const tomorrow = dateOffset(getNairobiToday(), 1);
    const death = event("death-tomorrow", "death", 3, tomorrow);
    const sale = event("sale-tomorrow", "sale", 4, tomorrow);

    assert.equal(populationAtDate(20, [death]), 20);
    assert.equal(populationAtDate(20, [sale]), 20);
    assert.equal(populationAtDate(20, [death], tomorrow), 17);
    assert.equal(populationAtDate(20, [sale], tomorrow), 16);
  });

  it("counts a population event dated today in today's count", () => {
    const today = getNairobiToday();
    assert.equal(populationAtDate(20, [event("death-today", "death", 3, today)]), 17);
  });

  it("keeps a cow active until its future sale date", () => {
    const today = getNairobiToday();
    const tomorrow = dateOffset(today, 1);
    const sale = { ...event("sale-tomorrow", "sale", 1, tomorrow), species: "cattle" as const };

    assert.equal(livestockStatusFromEvents([sale], today), "active");
    assert.equal(livestockStatusFromEvents([sale], tomorrow), "sold");
  });

  it("applies all same-day event changes together and rejects a negative day-end population", () => {
    const events = [event("a", "death", 24, "2026-01-02"), event("b", "addition", 5, "2026-01-02")];
    assert.equal(populationAtDate(20, events), 1);
    assert.equal(hasNonNegativePopulation(20, events), true);
    assert.equal(hasNonNegativePopulation(20, [events[0]]), false);
  });

  it("dry-run plans only explainable adjustments and flags ambiguous poultry losses", () => {
    const poultry = [{ id: "batch", breed: "Flock", initial_count: 100, current_count: 90 }];
    const livestock = [{ id: "cow", name: "Daisy", status: "deceased" }];
    const events: PopulationEventRow[] = [];
    const dryRun = buildPopulationBackfillPlan({ poultry, livestock, events });
    assert.equal(dryRun.candidates.length, 1);
    assert.equal(dryRun.candidates[0].species, "cattle");
    assert.equal(dryRun.unresolved.length, 1);

    const explicitlyClassified = buildPopulationBackfillPlan({ poultry, livestock, events, poultryLossType: "death" });
    assert.equal(explicitlyClassified.candidates.length, 2);
    assert.ok(explicitlyClassified.candidates.some((item) => item.species === "poultry" && item.eventType === "death" && item.count === 10));
  });

  it("does not propose a duplicate terminal cattle event already reflected in ledger count", () => {
    const sale = { ...event("sale", "sale", 1, "2026-01-02"), species: "cattle" as const, target_id: "cow", target_name: "Daisy" };
    const plan = buildPopulationBackfillPlan({
      poultry: [],
      livestock: [{ id: "cow", name: "Daisy", status: "sold" }],
      events: [sale],
    });
    assert.equal(plan.candidates.length, 0);
    assert.equal(plan.unresolved.length, 0);
  });
});
