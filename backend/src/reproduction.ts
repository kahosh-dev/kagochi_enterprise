import { getCalendarMonthsBetween, getDaysBetween, getNairobiToday } from "./age.js";
import { hasNonNegativePopulation, livestockInitialCount, livestockStatusFromEvents, populationAtDate, type PopulationEventLike } from "./population.js";

export const MIN_CALVING_AGE_MONTHS = 15;
export const MIN_CALVING_INTERVAL_DAYS = 150;

export type ReproductionRule =
  | "DAM_NOT_FOUND"
  | "DAM_CANNOT_CALVE"
  | "CALVING_DATE_IN_FUTURE"
  | "CALVING_BEFORE_MINIMUM_AGE"
  | "CALVING_TOO_SOON"
  | "CALVING_HAS_MILK"
  | "CALVING_CALF_DEPENDENCIES"
  | "HARVEST_TARGET_NOT_FOUND"
  | "HARVEST_TARGET_INACTIVE"
  | "HARVEST_COUNT_INVALID"
  | "HARVEST_EXCEEDS_LIVE_COUNT"
  | "HARVEST_BEFORE_TARGET"
  | "POPULATION_SNAPSHOT_REQUIRES_BACKFILL"
  | "INVALID_RECORD"
  | "IDEMPOTENCY_KEY_CONFLICT"
  | "CONFIRMATION_TARGET_NOT_FOUND"
  | "CONFIRMATION_TARGET_INVALID"
  | "CONFIRMATION_DATE_BEFORE_BIRTH";

export class ReproductionError extends Error {
  constructor(readonly code: ReproductionRule, readonly details: string[] = []) {
    super(code === "CALVING_CALF_DEPENDENCIES" ? details.join("; ") : code);
  }
}

export function calvingCalfIds(calfIds: string, legacyCalfId: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(calfIds || "[]");
  } catch {
    throw new ReproductionError("INVALID_RECORD");
  }
  if (!Array.isArray(parsed) || parsed.some((id) => typeof id !== "string")) {
    throw new ReproductionError("INVALID_RECORD");
  }
  return [...new Set([...parsed, legacyCalfId].filter((id): id is string => id.length > 0))];
}

export interface CalvingDam {
  id: string;
  name: string;
  sex: string;
  status: string;
  category: string;
  date_of_birth: string;
  dam_id?: string;
}

export function validateCalving(
  dam: CalvingDam | undefined,
  date: string,
  priorCalvings: readonly string[],
  populationEvents: readonly PopulationEventLike[],
  options: {
    today?: string;
    minimumAgeMonths?: number;
    minimumIntervalDays?: number;
  } = {},
): ReproductionRule | null {
  if (!dam) return "DAM_NOT_FOUND";
  const today = options.today ?? getNairobiToday();
  if (date > today) return "CALVING_DATE_IN_FUTURE";

  const normalizedSex = dam.sex.trim().toLowerCase();
  if (normalizedSex !== "female") return "DAM_CANNOT_CALVE";
  const status = populationEvents.length > 0
    ? livestockStatusFromEvents(
        populationEvents,
        date,
        livestockInitialCount(dam.dam_id, dam.date_of_birth, populationEvents, date),
      )
    : dam.status;
  if (status === "deceased" || status === "sold" || status === "transferred") return "DAM_CANNOT_CALVE";

  const birthDate = dam.date_of_birth.slice(0, 10);
  if (!birthDate || getCalendarMonthsBetween(birthDate, date) < (options.minimumAgeMonths ?? MIN_CALVING_AGE_MONTHS)) {
    return "CALVING_BEFORE_MINIMUM_AGE";
  }
  if (priorCalvings.some((prior) => getDaysBetween(prior.slice(0, 10), date) < (options.minimumIntervalDays ?? MIN_CALVING_INTERVAL_DAYS))) {
    return "CALVING_TOO_SOON";
  }
  return null;
}

export function validateHarvest(input: {
  initialCount: number;
  events: readonly PopulationEventLike[];
  date: string;
  count: number;
  eventId?: string;
}): ReproductionRule | null {
  if (!Number.isInteger(input.count) || input.count < 1) return "HARVEST_COUNT_INVALID";
  const liveCount = Math.max(0, populationAtDate(input.initialCount, input.events, input.date.slice(0, 10)));
  if (liveCount <= 0) return "HARVEST_TARGET_INACTIVE";
  if (input.count > liveCount) return "HARVEST_EXCEEDS_LIVE_COUNT";
  if (!hasNonNegativePopulation(input.initialCount, [
    ...input.events,
    { id: input.eventId ?? "proposed-harvest", event_type: "sale", count: input.count, date: input.date },
  ])) return "HARVEST_EXCEEDS_LIVE_COUNT";
  return null;
}

export function harvestEventType(destination: string): "sale" | "death" {
  return destination === "sold" ? "sale" : "death";
}
