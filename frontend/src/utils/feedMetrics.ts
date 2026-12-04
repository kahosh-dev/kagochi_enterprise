import type { FeedType, FeedingRecord } from "../types/farm";

export interface FeedKgSummary {
  totalKg: number | null;
  estimated: boolean;
  unknownRecords: number;
}

export function getFeedingRecordKg(
  record: FeedingRecord,
  feedTypes: FeedType[],
): { kg: number | null; estimated: boolean } {
  const unit = record.unit.toLowerCase();
  const quantity = Number(record.quantity);
  if (!Number.isFinite(quantity)) return { kg: null, estimated: false };
  if (unit === "kg") return { kg: quantity, estimated: false };
  if (unit === "g") return { kg: quantity / 1000, estimated: false };

  const feedType = feedTypes.find((feed) =>
    feed.name.toLowerCase() === record.feedType.toLowerCase()
      && feed.animalType.toLowerCase() === record.animalType.toLowerCase(),
  );
  const kgPerUnit = record.kgPerUnitOverride ?? feedType?.kgPerUnit ?? null;
  if (kgPerUnit === null || !Number.isFinite(kgPerUnit) || kgPerUnit <= 0) {
    return { kg: null, estimated: false };
  }
  return { kg: quantity * kgPerUnit, estimated: true };
}

export function summarizeFeedingKg(
  records: FeedingRecord[],
  feedTypes: FeedType[],
): FeedKgSummary {
  let totalKg = 0;
  let estimated = false;
  let unknownRecords = 0;
  for (const record of records) {
    const result = getFeedingRecordKg(record, feedTypes);
    if (result.kg === null) {
      unknownRecords += 1;
    } else {
      totalKg += result.kg;
      estimated ||= result.estimated;
    }
  }
  return {
    totalKg: unknownRecords > 0 ? null : totalKg,
    estimated,
    unknownRecords,
  };
}
