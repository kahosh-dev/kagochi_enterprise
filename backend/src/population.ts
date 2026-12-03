import type { PopulationEventRow } from "./store.js";
import { getNairobiToday } from "./age.js";

export type PopulationEventLike = Pick<PopulationEventRow, "event_type" | "count" | "date" | "id">;

export function eventPopulationDelta(eventType: string, count: number): number {
  if (eventType === "addition" || eventType === "transfer_in") return count;
  if (eventType === "death" || eventType === "sale" || eventType === "transfer_out") return -count;
  return 0;
}

/** Apply ledger entries chronologically. Events on one calendar day are a single net change. */
export function populationAtDate(
  initialCount: number,
  events: readonly PopulationEventLike[],
  asOfDate = getNairobiToday(),
): number {
  const byDay = new Map<string, number>();
  for (const event of events) {
    const eventDate = event.date.slice(0, 10);
    if (eventDate > asOfDate) continue;
    byDay.set(eventDate, (byDay.get(eventDate) ?? 0) + eventPopulationDelta(event.event_type, event.count));
  }
  let count = initialCount;
  for (const date of [...byDay.keys()].sort()) count += byDay.get(date) ?? 0;
  return count;
}

export function hasNonNegativePopulation(initialCount: number, events: readonly PopulationEventLike[]): boolean {
  const byDay = new Map<string, number>();
  for (const event of events) {
    byDay.set(event.date, (byDay.get(event.date) ?? 0) + eventPopulationDelta(event.event_type, event.count));
  }
  let count = initialCount;
  for (const date of [...byDay.keys()].sort()) {
    count += byDay.get(date) ?? 0;
    if (count < 0) return false;
  }
  return true;
}

export function livestockInitialCount(
  damId: string | null | undefined,
  birthDate: string | null | undefined,
  events: readonly PopulationEventLike[],
  asOfDate = getNairobiToday(),
): number {
  if (!damId) return 1;
  const dateOfBirth = birthDate?.slice(0, 10) ?? "";
  if (dateOfBirth && dateOfBirth > asOfDate) return 0;
  return dateOfBirth && events.some(
    (event) => event.event_type === "addition" && event.date.slice(0, 10) === dateOfBirth,
  ) ? 0 : 1;
}

export function livestockStatusFromEvents(
  events: readonly PopulationEventLike[],
  asOfDate = getNairobiToday(),
  initialCount = 1,
): "active" | "sold" | "deceased" | "transferred" {
  const byDay = new Map<string, PopulationEventLike[]>();
  for (const event of events) {
    const date = event.date.slice(0, 10);
    if (date > asOfDate) continue;
    const dayEvents = byDay.get(date) ?? [];
    dayEvents.push(event);
    byDay.set(date, dayEvents);
  }
  let count = initialCount;
  let terminal: "sold" | "deceased" | "transferred" = "transferred";
  for (const date of [...byDay.keys()].sort()) {
    const dayEvents = byDay.get(date) ?? [];
    count += dayEvents.reduce((delta, event) => delta + eventPopulationDelta(event.event_type, event.count), 0);
    if (count <= 0) {
      if (dayEvents.some((event) => event.event_type === "death")) terminal = "deceased";
      else if (dayEvents.some((event) => event.event_type === "sale")) terminal = "sold";
      else terminal = "transferred";
    }
  }
  return count > 0 ? "active" : terminal;
}

export interface PopulationBackfillCandidate {
  species: "poultry" | "cattle";
  targetId: string;
  targetName: string;
  eventType: "addition" | "death" | "sale" | "transfer_out";
  count: number;
  reason: string;
}

/** Build an explicit proposal; applying it requires an operator-selected date and poultry loss classification. */
export function buildPopulationBackfillPlan(input: {
  poultry: readonly { id: string; breed: string; initial_count: number; current_count: number }[];
  livestock: readonly { id: string; name: string; status: string }[];
  events: readonly PopulationEventRow[];
  poultryLossType?: "death" | "sale";
}): { candidates: PopulationBackfillCandidate[]; unresolved: string[] } {
  const candidates: PopulationBackfillCandidate[] = [];
  const unresolved: string[] = [];
  const ledgerByTarget = new Map<string, PopulationEventRow[]>();
  for (const event of input.events) {
    const key = `${event.species}:${event.target_id}`;
    const group = ledgerByTarget.get(key) ?? [];
    group.push(event);
    ledgerByTarget.set(key, group);
  }

  for (const batch of input.poultry) {
    const events = ledgerByTarget.get(`poultry:${batch.id}`) ?? [];
    const ledgerCount = populationAtDate(batch.initial_count, events, getNairobiToday());
    const delta = batch.current_count - ledgerCount;
    if (delta === 0) continue;
    if (delta > 0) {
      candidates.push({ species: "poultry", targetId: batch.id, targetName: batch.breed, eventType: "addition", count: delta, reason: "Legacy current-count reconciliation; addition type inferred from snapshot only." });
    } else if (!input.poultryLossType) {
      unresolved.push(`Poultry ${batch.id} (${batch.breed}): snapshot is ${Math.abs(delta)} below ledger; choose whether this shortfall represents death or sale.`);
    } else {
      candidates.push({ species: "poultry", targetId: batch.id, targetName: batch.breed, eventType: input.poultryLossType, count: Math.abs(delta), reason: "Legacy current-count reconciliation; loss classification explicitly selected by operator." });
    }
  }

  for (const animal of input.livestock) {
    if (animal.status !== "sold" && animal.status !== "deceased" && animal.status !== "transferred") continue;
    const events = ledgerByTarget.get(`cattle:${animal.id}`) ?? [];
    const ledgerCount = populationAtDate(1, events, getNairobiToday());
    if (ledgerCount <= 0) continue;
    const expectedType = animal.status === "sold" ? "sale" : animal.status === "deceased" ? "death" : "transfer_out";
    const hasMatching = events.some((event) => event.event_type === expectedType);
    if (hasMatching) continue;
    if (ledgerCount !== 1) {
      unresolved.push(`Cattle ${animal.id} (${animal.name}): terminal legacy status conflicts with ledger population ${ledgerCount}.`);
      continue;
    }
    candidates.push({ species: "cattle", targetId: animal.id, targetName: animal.name, eventType: expectedType, count: 1, reason: "Legacy livestock status backfill; operator-supplied event date required." });
  }
  return { candidates, unresolved };
}
