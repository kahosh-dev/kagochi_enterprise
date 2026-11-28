import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  computeLiveCountOnDate,
  computeAnimalsInPeriod,
  computeDailyCountsForPeriod,
} from "../src/asOfDate.service.js";
import type { PopulationEventLike } from "../src/population.js";

describe("As-Of-Date Engine", () => {
  it("cow dies on 12 Nov: alive on 5 Nov, 0 on 12 Nov and 13 Nov, 11 liveDays in Nov", () => {
    const events: PopulationEventLike[] = [
      { id: "e1", event_type: "death", count: 1, date: "2026-11-12" },
    ];
    assert.equal(computeLiveCountOnDate(1, events, "2026-11-05"), 1);
    assert.equal(computeLiveCountOnDate(1, events, "2026-11-12"), 0);
    assert.equal(computeLiveCountOnDate(1, events, "2026-11-13"), 0);

    const period = computeAnimalsInPeriod(
      [{ id: "cow-1", name: "Bessie", initialCount: 1, dateAdded: "2026-01-01" }],
      new Map([["cow-1", events]]),
      "2026-11-01",
      "2026-11-30",
    );
    assert.equal(period.length, 1);
    assert.equal(period[0].liveDays, 11);
    assert.equal(period[0].startCount, 1);
    assert.equal(period[0].endCount, 0);
  });

  it("10 chickens die on 12 Nov: daily counts drop from 100 to 90 from 12 Nov onward", () => {
    const events: PopulationEventLike[] = [
      { id: "e2", event_type: "death", count: 10, date: "2026-11-12" },
    ];
    assert.equal(computeLiveCountOnDate(100, events, "2026-11-11"), 100);
    assert.equal(computeLiveCountOnDate(100, events, "2026-11-12"), 90);
    assert.equal(computeLiveCountOnDate(100, events, "2026-11-13"), 90);

    const daily = computeDailyCountsForPeriod(
      [{ id: "flock-1", initialCount: 100, dateAdded: "2026-10-01" }],
      new Map([["flock-1", events]]),
      "2026-11-10",
      "2026-11-14",
    );
    assert.deepEqual(daily, [
      { date: "2026-11-10", count: 100 },
      { date: "2026-11-11", count: 100 },
      { date: "2026-11-12", count: 90 },
      { date: "2026-11-13", count: 90 },
      { date: "2026-11-14", count: 90 },
    ]);
  });
});
