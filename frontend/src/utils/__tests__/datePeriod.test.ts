import assert from "node:assert/strict";
import { test } from "node:test";
import { getLocalDateString, getNairobiDateString } from "../datePeriod.ts";

test("date helpers use the Nairobi calendar day when UTC is still on the previous date", () => {
  const utcDate = new Date("2026-03-01T22:30:00.000Z");
  assert.equal(getNairobiDateString(utcDate), "2026-03-02");
  assert.equal(getLocalDateString(utcDate), "2026-03-02");
});

test("date helpers use tomorrow's Nairobi date at 21:30 UTC", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T21:30:00.000Z") });
  assert.equal(getNairobiDateString(), "2026-12-04");
  assert.equal(getLocalDateString(), "2026-12-04");
});
