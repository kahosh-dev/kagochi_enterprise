import assert from "node:assert/strict";
import { test } from "node:test";
import { getNairobiToday } from "../src/age.js";
import { isoDate } from "../src/schemas.js";

test("backend date validation uses Nairobi's next day at 21:30 UTC", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T21:30:00.000Z") });

  assert.equal(getNairobiToday(), "2026-12-04");
  assert.equal(isoDate.safeParse("2026-12-04").success, true);
  assert.equal(isoDate.safeParse("2026-12-05").success, false);
});
