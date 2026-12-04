import { useEffect, useMemo, useState } from "react";
import type { HarvestRecord, PoultryBatch, WeightRecord } from "../types/farm";
import {
  addHarvestRecord,
  addWeightRecord,
  deleteHarvestRecord,
  deleteWeightRecord,
  loadHarvestRecords,
  loadWeightRecords,
  updateHarvestRecord,
  updateWeightRecord,
} from "../services/storage";
import { getNairobiToday, getWeeksBetween } from "../utils/age";
import { computePoultryStage, classifyPoultryType } from "../utils/stageEngine";
import { LIFE_STAGE_CONFIG } from "../config/lifeStages";
import { Badge, Button, EmptyState, ErrorBanner, Field, Modal, Notice, Panel, Segmented, StatCard } from "./ui";

type HistoryFilter = "today" | "week" | "month" | "all";
type DeleteTarget = { type: "weight" | "harvest"; id: string } | null;

function subtractDays(date: string, days: number): string {
  const result = new Date(`${date}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() - days);
  return result.toISOString().slice(0, 10);
}

export default function PoultryMeatModal({
  open,
  onClose,
  batch,
  onRecordSaved,
}: {
  open: boolean;
  onClose: () => void;
  batch: PoultryBatch;
  onRecordSaved: () => Promise<void>;
}) {
  const [weights, setWeights] = useState<WeightRecord[]>([]);
  const [harvests, setHarvests] = useState<HarvestRecord[]>([]);
  const [filter, setFilter] = useState<HistoryFilter>("today");
  const [form, setForm] = useState<"weight" | "harvest" | null>(null);
  const [editingWeightId, setEditingWeightId] = useState<string | null>(null);
  const [editingHarvestId, setEditingHarvestId] = useState<string | null>(null);
  const [date, setDate] = useState(getNairobiToday());
  const [sampleSize, setSampleSize] = useState("5");
  const [averageWeight, setAverageWeight] = useState("");
  const [countHarvested, setCountHarvested] = useState("1");
  const [destination, setDestination] = useState<"sold" | "home_use" | "slaughtered">("sold");
  const [pricePerKg, setPricePerKg] = useState("");
  const [notes, setNotes] = useState("");
  const [recordIncome, setRecordIncome] = useState(true);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget>(null);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  async function refreshHistory() {
    setLoading(true);
    setError("");
    try {
      const [weightRows, harvestRows] = await Promise.all([loadWeightRecords(), loadHarvestRecords()]);
      setWeights(weightRows);
      setHarvests(harvestRows);
    } catch (reason) {
      console.error(reason);
      setError(reason instanceof Error ? reason.message : "Could not load meat history.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open) void refreshHistory();
  }, [open, batch.id]);

  const batchWeights = useMemo(
    () => weights.filter((item) => item.targetType === "poultry" && item.targetId === batch.id),
    [weights, batch.id],
  );
  const batchHarvests = useMemo(
    () => harvests.filter((item) => item.species === "poultry" && item.targetId === batch.id),
    [harvests, batch.id],
  );
  const latestWeight = useMemo(
    () => [...batchWeights].sort((a, b) => b.date.localeCompare(a.date))[0],
    [batchWeights],
  );
  const latestAverage = latestWeight?.weightKg ?? 0;
  const liveBirds = Math.max(0, batch.currentCount);
  const estimatedMeatWeight = liveBirds * latestAverage;
  const harvestedSoFar = batchHarvests.reduce((sum, item) => sum + item.countHarvested, 0);
  const weeks = getWeeksBetween(batch.hatchDate || batch.dateAdded, getNairobiToday());
  const birdType = classifyPoultryType(batch.purpose);
  const stage = computePoultryStage(
    batch.hatchDate || null,
    batch.purpose,
    batch.breed,
    "active",
    getNairobiToday(),
    undefined,
    batch.currentCount,
  );
  const daysToTarget = Math.max(0, (LIFE_STAGE_CONFIG.poultry.broilerReadyForSaleWeeks - weeks) * 7);
  const filteredHistory = useMemo(() => {
    const today = getNairobiToday();
    const from = filter === "today" ? today
      : filter === "week" ? subtractDays(today, 6)
      : filter === "month" ? subtractDays(today, 29)
      : "";
    return [
      ...batchWeights.map((record) => ({ kind: "weight" as const, date: record.date, record })),
      ...batchHarvests.map((record) => ({ kind: "harvest" as const, date: record.date, record })),
    ]
      .filter((item) => !from || item.date >= from)
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [batchWeights, batchHarvests, filter]);
  const totalHarvestWeight = Number(countHarvested || 0) * Number(averageWeight || 0);
  const revenue = totalHarvestWeight * Number(pricePerKg || 0);

  function openWeightForm(record?: WeightRecord) {
    setError("");
    setSuccess("");
    setEditingHarvestId(null);
    setEditingWeightId(record?.id ?? null);
    setForm("weight");
    setDate(record?.date ?? getNairobiToday());
    setSampleSize(String(record?.sampleSize ?? 5));
    setAverageWeight(record ? String(record.weightKg) : "");
    setNotes(record?.notes ?? "");
  }

  function openHarvestForm(record?: HarvestRecord) {
    setError("");
    setSuccess("");
    setEditingWeightId(null);
    setEditingHarvestId(record?.id ?? null);
    setForm("harvest");
    setDate(record?.date ?? getNairobiToday());
    setCountHarvested(String(record?.countHarvested ?? 1));
    setAverageWeight(record ? String(record.averageWeightKg) : "");
    setDestination(record?.destination === "home_use" ? "home_use" : record?.destination === "slaughtered" || record?.destination === "processing" ? "slaughtered" : "sold");
    setPricePerKg(record?.sellingPricePerKg ? String(record.sellingPricePerKg) : "");
    setRecordIncome(Boolean(record?.incomeId));
    setNotes(record?.notes ?? "");
    if (!record) setIdempotencyKey(globalThis.crypto.randomUUID());
  }

  function closeForm() {
    setForm(null);
    setEditingWeightId(null);
    setEditingHarvestId(null);
    setNotes("");
  }

  async function saveWeight(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const input = {
        targetType: "poultry" as const,
        targetId: batch.id,
        date,
        weightKg: Number(averageWeight),
        sampleSize: Number(sampleSize),
        notes,
      };
      if (editingWeightId) await updateWeightRecord(editingWeightId, input);
      else await addWeightRecord(input);
      setSuccess("Weight check saved.");
      closeForm();
      await Promise.all([refreshHistory(), onRecordSaved()]);
    } catch (reason) {
      console.error(reason);
      setError(reason instanceof Error ? reason.message : "Could not save weight check.");
    } finally {
      setSaving(false);
    }
  }

  async function saveHarvest(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const input = {
        targetId: batch.id,
        targetName: `${batch.breed} (${batch.purpose})`,
        species: "poultry" as const,
        date,
        countHarvested: Number(countHarvested),
        totalWeightKg: totalHarvestWeight,
        averageWeightKg: Number(averageWeight),
        sellingPricePerKg: Number(pricePerKg || 0),
        totalRevenue: destination === "sold" ? revenue : 0,
        destination,
        notes,
        recordIncome: destination === "sold" && Number(pricePerKg) > 0 && recordIncome,
      };
      if (editingHarvestId) await updateHarvestRecord(editingHarvestId, input);
      else await addHarvestRecord(input, idempotencyKey);
      setSuccess("Harvest saved.");
      closeForm();
      await Promise.all([refreshHistory(), onRecordSaved()]);
    } catch (reason) {
      console.error(reason);
      setError(reason instanceof Error ? reason.message : "Could not save harvest.");
    } finally {
      setSaving(false);
    }
  }

  async function removeHistoryItem() {
    if (!deleteTarget) return;
    setSaving(true);
    try {
      if (deleteTarget.type === "weight") await deleteWeightRecord(deleteTarget.id);
      else await deleteHarvestRecord(deleteTarget.id);
      setDeleteTarget(null);
      setSuccess("History record deleted.");
      await Promise.all([refreshHistory(), onRecordSaved()]);
    } catch (reason) {
      console.error(reason);
      setError(reason instanceof Error ? reason.message : "Could not delete history record.");
    } finally {
      setSaving(false);
    }
  }

  function renderHistoryActions(item: (typeof filteredHistory)[number]) {
    return (
      <div className="kf-actions-cell">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => item.kind === "weight" ? openWeightForm(item.record) : openHarvestForm(item.record)}
        >
          Edit
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setDeleteTarget({ type: item.kind, id: item.record.id })}
        >
          Delete
        </Button>
      </div>
    );
  }

  return (
    <>
      <Modal open={open} onClose={onClose} title="Meat production" subtitle={`${batch.breed} · ${batch.purpose}`} size="lg">
        <div className="kf-stack">
          {error && <ErrorBanner message={error} />}
          {success && <Notice tone="success">{success}</Notice>}
          <div className="kf-meat-header-chips">
            <Badge tone="forest">Live birds: {liveBirds.toLocaleString()}</Badge>
            <Badge tone="blue">Age: {weeks} weeks · {stage.stageLabel}</Badge>
            <Badge tone={stage.canRecordMeat ? "green" : "amber"}>
              {birdType === "broiler"
                ? (stage.canRecordMeat ? "Ready for sale" : `${daysToTarget} days to target harvest`)
                : (stage.canRecordMeat ? "Ready for sale" : "Meat checks by plan")}
            </Badge>
          </div>

          <div className="kf-grid kf-grid--stats">
            <StatCard label="Live birds" value={liveBirds.toLocaleString()} />
            <StatCard label="Latest average weight" value={latestWeight ? `${latestAverage.toFixed(2)} kg` : "—"} />
            <StatCard label="Estimated meat weight" value={latestWeight ? `${estimatedMeatWeight.toFixed(1)} kg` : "—"} hint="Live birds × latest average weight" />
            <StatCard label="Harvested so far" value={harvestedSoFar.toLocaleString()} />
            <StatCard label="Remaining" value={liveBirds.toLocaleString()} />
          </div>

          <Notice tone={stage.canRecordMeat ? "success" : "info"}>
            {birdType === "broiler"
              ? `Ready for harvest at 6–8 weeks. ${latestWeight ? `Latest average weight ${latestAverage.toFixed(2)} kg.` : "Record a weight check to estimate meat weight."}`
              : `Dual-purpose birds can be harvested at the Layer stage. ${latestWeight ? `Latest average weight ${latestAverage.toFixed(2)} kg.` : "Record a weight check to estimate meat weight."}`}
          </Notice>

          <div className="kf-actions-cell">
            <Button onClick={() => openWeightForm()}>Record weight check</Button>
            {stage.canRecordMeat && (
              <Button onClick={() => openHarvestForm()}>Record harvest</Button>
            )}
          </div>

          {form && (
            <Panel title={form === "weight" ? (editingWeightId ? "Edit weight check" : "Record weight check") : (editingHarvestId ? "Edit harvest" : "Record harvest")}>
              <form onSubmit={form === "weight" ? saveWeight : saveHarvest} className="kf-stack">
                <div className="kf-form-grid">
                  <Field label="Date" htmlFor="meatRecordDate" required>
                    <input id="meatRecordDate" type="date" max={getNairobiToday()} value={date} onChange={(event) => setDate(event.target.value)} required />
                  </Field>
                  {form === "weight" ? (
                    <>
                      <Field label="Sample size" htmlFor="meatSampleSize" required>
                        <input id="meatSampleSize" type="number" min="1" max={liveBirds || 1} step="1" value={sampleSize} onChange={(event) => setSampleSize(event.target.value)} required />
                      </Field>
                      <Field label="Average weight (kg)" htmlFor="sampleAverageWeight" required>
                        <input id="sampleAverageWeight" type="number" min="0.01" step="0.01" value={averageWeight} onChange={(event) => setAverageWeight(event.target.value)} required />
                      </Field>
                    </>
                  ) : (
                    <>
                      <Field label="Number harvested" htmlFor="countHarvested" required>
                        <input id="countHarvested" type="number" min="1" max={liveBirds} step="1" value={countHarvested} onChange={(event) => setCountHarvested(event.target.value)} required />
                      </Field>
                      <Field label="Average live weight (kg)" htmlFor="harvestAverageWeight" required>
                        <input id="harvestAverageWeight" type="number" min="0.01" step="0.01" value={averageWeight} onChange={(event) => setAverageWeight(event.target.value)} required />
                      </Field>
                      <Field label="Total weight (kg)" htmlFor="harvestTotalWeight">
                        <input id="harvestTotalWeight" readOnly value={totalHarvestWeight ? totalHarvestWeight.toFixed(2) : ""} />
                      </Field>
                      <Field label="Destination" htmlFor="meatDestination" required>
                        <select id="meatDestination" value={destination} onChange={(event) => setDestination(event.target.value as "sold" | "home_use" | "slaughtered")}>
                          <option value="sold">Sold</option>
                          <option value="home_use">Home use</option>
                          <option value="slaughtered">Slaughter</option>
                        </select>
                      </Field>
                      <Field label="Price per kg (optional)" htmlFor="meatPrice">
                        <input id="meatPrice" type="number" min="0" step="0.01" value={pricePerKg} onChange={(event) => setPricePerKg(event.target.value)} />
                      </Field>
                      {destination === "sold" && Number(pricePerKg) > 0 && (
                        <label className="kf-field">
                          <span className="kf-label-text">Also record as income</span>
                          <input type="checkbox" checked={recordIncome} onChange={(event) => setRecordIncome(event.target.checked)} />
                        </label>
                      )}
                    </>
                  )}
                  <Field label="Notes (optional)" htmlFor="meatRecordNotes" span="full">
                    <input id="meatRecordNotes" value={notes} onChange={(event) => setNotes(event.target.value)} />
                  </Field>
                </div>
                {error && <ErrorBanner message={error} />}
                <div className="kf-form-actions">
                  <Button type="button" variant="ghost" onClick={closeForm}>Cancel</Button>
                  <Button type="submit" loading={saving} disabled={form === "harvest" && Number(countHarvested) > liveBirds}>
                    Save
                  </Button>
                </div>
              </form>
            </Panel>
          )}

          <Panel
            title={`Meat history (${filteredHistory.length})`}
            actions={
              <Segmented
                label="Filter meat history"
                options={[
                  { value: "today", label: "Today" },
                  { value: "week", label: "7 days" },
                  { value: "month", label: "30 days" },
                  { value: "all", label: "All" },
                ]}
                value={filter}
                onChange={(value) => setFilter(value as HistoryFilter)}
              />
            }
          >
            {loading ? (
              <EmptyState title="Loading meat history…" description="Fetching weight checks and harvests." />
            ) : filteredHistory.length === 0 ? (
              <EmptyState title="No meat history for this period" description="Record a weight check or harvest to begin." />
            ) : (
              <>
                <div className="kf-table-wrap kf-meat-history-desktop">
                  <table className="kf-table">
                    <thead><tr><th>Date</th><th>Activity</th><th>Count / sample</th><th>Weight</th><th>Destination / notes</th><th>Actions</th></tr></thead>
                    <tbody>
                      {filteredHistory.map((item) => (
                        <tr key={`${item.kind}-${item.record.id}`}>
                          <td>{item.date}</td>
                          <td>{item.kind === "weight" ? "Weight check" : "Harvest"}</td>
                          <td>{item.kind === "weight" ? `Sample ${item.record.sampleSize}` : `${item.record.countHarvested} birds`}</td>
                          <td>{item.kind === "weight" ? `${item.record.weightKg.toFixed(2)} kg avg.` : `${item.record.totalWeightKg.toFixed(2)} kg total`}</td>
                          <td>{item.kind === "harvest" ? item.record.destination : item.record.notes || "—"}</td>
                          <td>{renderHistoryActions(item)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="kf-meat-history-cards">
                  {filteredHistory.map((item) => (
                    <article key={`${item.kind}-${item.record.id}`} className="kf-panel" style={{ padding: 12 }}>
                      <strong>{item.kind === "weight" ? "Weight check" : "Harvest"} · {item.date}</strong>
                      <div>{item.kind === "weight" ? `Sample ${item.record.sampleSize} · ${item.record.weightKg.toFixed(2)} kg avg.` : `${item.record.countHarvested} birds · ${item.record.totalWeightKg.toFixed(2)} kg · ${item.record.destination}`}</div>
                      {item.kind === "weight" && item.record.notes && <div>{item.record.notes}</div>}
                      {renderHistoryActions(item)}
                    </article>
                  ))}
                </div>
              </>
            )}
          </Panel>
        </div>
      </Modal>

      <Modal
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        title="Delete history record?"
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteTarget(null)}>Cancel</Button>
            <Button variant="danger" loading={saving} onClick={removeHistoryItem}>Delete</Button>
          </>
        }
      >
        <p>This will remove the selected weight check or transactionally undo the harvest event.</p>
      </Modal>
    </>
  );
}
