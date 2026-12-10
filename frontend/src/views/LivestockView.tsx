import { useEffect, useMemo, useState } from "react";
import {
  loadLivestock,
  addLivestock,
  updateLivestock,
  deleteLivestock,
  loadProduction,
  loadPopulationEvents,
  confirmLivestockCalvings,
  addCalvingEvent,
  addWeightRecord,
  addHarvestRecord,
} from "../services/storage";
import type {
  LivestockAnimal,
  LivestockCalvingConfirmation,
  ProductionRecord,
  PopulationEvent,
} from "../types/farm";
import {
  Beef,
  Calendar,
  Clock,
  Milk,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import AnimalProductionModal from "../components/AnimalProductionModal";
import {
  Badge,
  Button,
  EmptyState,
  ErrorBanner,
  Field,
  IconButton,
  Modal,
  Notice,
  PageHeader,
  Panel,
  Segmented,
  StatCard,
} from "../components/ui";
import {
  formatAnimalAge,
  estimateBirthDateFromAge,
  compareAgeByDate,
  getNairobiToday,
  getCalendarMonthsBetween,
} from "../utils/age";
import { computeCattleStage } from "../utils/stageEngine";
import { LIFE_STAGE_CONFIG } from "../config/lifeStages";

const CATEGORY_OPTIONS = [
  { value: "all", label: "All Herd" },
  { value: "calf", label: "Calves" },
  { value: "heifer", label: "Heifers" },
  { value: "cow", label: "Cows" },
  { value: "bull", label: "Bulls" },
];


export default function LivestockView() {
  const [animals, setAnimals] = useState<LivestockAnimal[]>([]);
  const [productionRecords, setProductionRecords] = useState<ProductionRecord[]>([]);
  const [popEvents, setPopEvents] = useState<PopulationEvent[]>([]);
  const [productionAnimal, setProductionAnimal] = useState<LivestockAnimal | null>(null);
  const [confirmAnimal, setConfirmAnimal] = useState<LivestockAnimal | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewChecked, setReviewChecked] = useState<Record<string, boolean>>({});
  const [reviewCounts, setReviewCounts] = useState<Record<string, string>>({});
  const [reviewDates, setReviewDates] = useState<Record<string, string>>({});
  const [confirmationCount, setConfirmationCount] = useState("1");
  const [confirmationDate, setConfirmationDate] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [ageSortOrder, setAgeSortOrder] = useState<"asc" | "desc">("desc"); // desc = oldest first
  const [deleteConfirm, setDeleteConfirm] = useState<{ id: string; name: string } | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);

  // Cattle form fields
  const [name, setName] = useState("");
  const [tagNumber, setTagNumber] = useState("");
  const [breed, setBreed] = useState("Friesian");
  const [category, setCategory] = useState<"calf" | "heifer" | "cow" | "bull">("cow");
  const [sex, setSex] = useState<"female" | "male">("female");
  const [damId, setDamId] = useState("");
  const [notes, setNotes] = useState("");
  const [dateAdded, setDateAdded] = useState(getNairobiToday());

  // Automatic Age fields
  const [ageEntryMode, setAgeEntryMode] = useState<"date" | "age">("date");
  const [dateOfBirth, setDateOfBirth] = useState<string>(getNairobiToday());
  const [ageVal, setAgeVal] = useState<string>("2");
  const [ageUnit, setAgeUnit] = useState<"days" | "weeks" | "months" | "years">("years");
  const [isBirthDateEstimated, setIsBirthDateEstimated] = useState<boolean>(false);
  const [hasCalvedBefore, setHasCalvedBefore] = useState(false);
  const [priorCalvings, setPriorCalvings] = useState("1");
  const [firstCalvedOn, setFirstCalvedOn] = useState("");
  const [calvingAnimal, setCalvingAnimal] = useState<LivestockAnimal | null>(null);
  const [calvingDate, setCalvingDate] = useState(getNairobiToday());
  const [calfName, setCalfName] = useState("");
  const [calfTag, setCalfTag] = useState("");
  const [calfSex, setCalfSex] = useState<"female" | "male">("female");
  const [calvingNotes, setCalvingNotes] = useState("");
  const [weightAnimal, setWeightAnimal] = useState<LivestockAnimal | null>(null);
  const [weightDate, setWeightDate] = useState(getNairobiToday());
  const [weightKg, setWeightKg] = useState("");
  const [weightNotes, setWeightNotes] = useState("");
  const [harvestAnimal, setHarvestAnimal] = useState<LivestockAnimal | null>(null);
  const [harvestDate, setHarvestDate] = useState(getNairobiToday());
  const [harvestWeightKg, setHarvestWeightKg] = useState("");
  const [harvestDestination, setHarvestDestination] = useState<"sold" | "home_use" | "slaughtered">("sold");
  const [harvestPricePerKg, setHarvestPricePerKg] = useState("");
  const [harvestNotes, setHarvestNotes] = useState("");
  const [harvestIdempotencyKey, setHarvestIdempotencyKey] = useState("");

  const [errorMsg, setErrorMsg] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  async function refreshAnimals() {
    try {
      setLoading(true);
      const [data, prod, events] = await Promise.all([
        loadLivestock(),
        loadProduction().catch(() => []),
        loadPopulationEvents({ species: "cattle" }).catch(() => []),
      ]);
      setAnimals(data);
      setProductionRecords(prod);
      setPopEvents(events);
    } catch (error) {
      console.error("Failed to load livestock:", error);
      setErrorMsg(error instanceof Error ? error.message : "Failed to load cattle records.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refreshAnimals();
  }, []);

  // Recalculate estimated DOB when entering age
  useEffect(() => {
    if (ageEntryMode === "age") {
      const parsed = parseFloat(ageVal);
      if (!isNaN(parsed) && parsed >= 0) {
        const est = estimateBirthDateFromAge(parsed, ageUnit, dateAdded || getNairobiToday());
        setDateOfBirth(est);
        setIsBirthDateEstimated(true);
      }
    }
  }, [ageVal, ageUnit, dateAdded, ageEntryMode]);

  // Dynamic age helper for an animal
  function getAnimalAgeInfo(animal: LivestockAnimal) {
    const deathOrSale = popEvents.find(
      (e) => e.targetId === animal.id && (e.eventType === "death" || e.eventType === "sale")
    );
    const asOfDate = deathOrSale
      ? deathOrSale.date
      : animal.status === "sold" || animal.status === "deceased"
      ? animal.dateAdded
      : undefined;
    const eventType = deathOrSale
      ? deathOrSale.eventType
      : animal.status === "sold"
      ? "sale"
      : animal.status === "deceased"
      ? "death"
      : undefined;

    const ageInfo = formatAnimalAge(animal.dateOfBirth, "cattle", {
      asOfDate,
      isEstimated: animal.isBirthDateEstimated,
      legacyAgeYears: animal.ageYears,
      eventType,
    });
    const stageResult = computeCattleStage(
      animal.dateOfBirth || null,
      animal.sex || "",
      Boolean(animal.hasCalved),
      animal.status,
      asOfDate,
      undefined,
      animal.category === "steer"
    );

    return { ageInfo, stageResult, deathOrSale };
  }

  // Category counts using dynamic calendar months from date_of_birth
  const countCalves = useMemo(
    () =>
      animals.filter((a) => {
        if (a.category === "calf") return true;
        if (!a.category) {
          const months = getCalendarMonthsBetween(a.dateOfBirth || a.dateAdded, getNairobiToday());
          return months < 6;
        }
        return false;
      }).length,
    [animals]
  );

  const countHeifers = useMemo(
    () =>
      animals.filter((a) => {
        if (a.category === "heifer") return true;
        if (!a.category && a.sex !== "male") {
          const months = getCalendarMonthsBetween(a.dateOfBirth || a.dateAdded, getNairobiToday());
          return months >= 6 && months < 24;
        }
        return false;
      }).length,
    [animals]
  );

  const countCows = useMemo(
    () =>
      animals.filter((a) => {
        if (a.category === "cow") return true;
        if (!a.category && a.sex !== "male") {
          const months = getCalendarMonthsBetween(a.dateOfBirth || a.dateAdded, getNairobiToday());
          return months >= 24;
        }
        return false;
      }).length,
    [animals]
  );

  const countBulls = useMemo(
    () => animals.filter((a) => a.category === "bull" || a.sex === "male").length,
    [animals]
  );

  // Transition alerts: calves now old enough (>= 6 months) to move to heifers/young bulls
  const calvesOldEnough = useMemo(() => {
    return animals.filter((a) => {
      if (a.category !== "calf" && a.category) return false;
      const months = getCalendarMonthsBetween(a.dateOfBirth || a.dateAdded, getNairobiToday());
      return months >= 6;
    });
  }, [animals]);

  function resetForm() {
    setEditingId(null);
    setName("");
    setTagNumber("");
    setBreed("Friesian");
    setCategory("cow");
    setSex("female");
    setDamId("");
    setNotes("");
    setDateAdded(getNairobiToday());
    setDateOfBirth(getNairobiToday());
    setAgeVal("2");
    setAgeUnit("years");
    setAgeEntryMode("date");
    setIsBirthDateEstimated(false);
    setHasCalvedBefore(false);
    setPriorCalvings("1");
    setFirstCalvedOn("");
    setErrorMsg("");
  }

  function startEdit(animal: LivestockAnimal) {
    setEditingId(animal.id);
    setName(animal.name);
    setTagNumber(animal.tagNumber || "");
    setBreed(animal.breed);
    setCategory(
      (animal.category as any) ||
        (animal.ageYears < 0.5 ? "calf" : animal.ageYears < 2 ? "heifer" : animal.sex === "male" ? "bull" : "cow")
    );
    setSex((animal.sex as any) || "female");
    setHasCalvedBefore(Boolean(animal.priorCalvings) || Boolean(animal.hasCalved));
    setPriorCalvings(String(animal.priorCalvings || 1));
    setFirstCalvedOn(animal.firstCalvedOn || "");
    setDamId(animal.damId || "");
    setNotes(animal.notes || "");
    setDateAdded(animal.dateAdded ? animal.dateAdded.slice(0, 10) : getNairobiToday());

    if (animal.dateOfBirth) {
      setDateOfBirth(animal.dateOfBirth.slice(0, 10));
      setIsBirthDateEstimated(Boolean(animal.isBirthDateEstimated));
      setAgeEntryMode(animal.isBirthDateEstimated ? "age" : "date");
      if (animal.isBirthDateEstimated) {
        const months = getCalendarMonthsBetween(animal.dateOfBirth, animal.dateAdded || getNairobiToday());
        setAgeVal(String(months));
        setAgeUnit("months");
      }
    } else {
      const est = estimateBirthDateFromAge(animal.ageYears || 1, "years", animal.dateAdded);
      setDateOfBirth(est);
      setIsBirthDateEstimated(true);
      setAgeEntryMode("age");
      setAgeVal(String(animal.ageYears || 1));
      setAgeUnit("years");
    }

    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setErrorMsg("");
    setSuccessMsg("");

    if (!name.trim()) {
      setErrorMsg("Please enter the animal name or identifier.");
      return;
    }
    if (!breed.trim()) {
      setErrorMsg("Please enter the cattle breed.");
      return;
    }

    const finalDob = dateOfBirth.trim() || getNairobiToday();
    // Calculate ageYears for backward compatibility
    const calcMonths = getCalendarMonthsBetween(finalDob, getNairobiToday());
    const calcAgeYears = Math.round((calcMonths / 12) * 10) / 10;

    try {
      setSaving(true);
      const payload = {
        name: name.trim(),
        type: "Cattle",
        breed: breed.trim(),
        ageYears: calcAgeYears,
        dateAdded,
        category,
        tagNumber: tagNumber.trim(),
        sex,
        damId: damId.trim(),
        status: "active",
        notes: notes.trim(),
        dateOfBirth: finalDob,
        isBirthDateEstimated,
        priorCalvings: sex === "female" && getCalendarMonthsBetween(finalDob, getNairobiToday()) >= 12 && hasCalvedBefore
          ? Math.max(1, Number(priorCalvings) || 1)
          : 0,
        firstCalvedOn: hasCalvedBefore ? firstCalvedOn : "",
      };

      if (editingId) {
        await updateLivestock(editingId, payload);
        setSuccessMsg(`Updated cattle record: ${name.trim()}`);
      } else {
        await addLivestock(payload);
        setSuccessMsg(`Added cattle record: ${name.trim()} (${category})`);
      }

      await refreshAnimals();
      resetForm();
    } catch (error) {
      console.error(error);
      setErrorMsg(error instanceof Error ? error.message : "Failed to save cattle record.");
    } finally {
      setSaving(false);
    }
  }

  async function saveConfirmations(confirmations: LivestockCalvingConfirmation[]) {
    try {
      setSaving(true);
      await confirmLivestockCalvings(confirmations);
      setSuccessMsg(`${confirmations.length} cow confirmation${confirmations.length === 1 ? "" : "s"} saved.`);
      setConfirmAnimal(null);
      setReviewOpen(false);
      await refreshAnimals();
    } catch (error) {
      console.error(error);
      setErrorMsg(error instanceof Error ? error.message : "Failed to confirm calving history.");
    } finally {
      setSaving(false);
    }
  }

  function openCowReview() {
    const heifers = animals.filter((animal) => {
      const { ageInfo, stageResult } = getAnimalAgeInfo(animal);
      const hasMilkRecords = productionRecords.some((record) => record.targetId === animal.id && record.type === "milk");
      return stageResult.stage === "heifer" && (ageInfo.months >= 24 || hasMilkRecords);
    });
    setReviewChecked(Object.fromEntries(heifers.map((animal) => [
      animal.id,
      Boolean(animal.notes && /promoted to cow/i.test(animal.notes) && !animal.hasCalved),
    ])));
    setReviewCounts(Object.fromEntries(heifers.map((animal) => [animal.id, String(animal.priorCalvings || 1)])));
    setReviewDates(Object.fromEntries(heifers.map((animal) => [animal.id, animal.firstCalvedOn || ""])));
    setReviewOpen(true);
  }

  async function handleRecordCalving() {
    if (!calvingAnimal) return;
    try {
      setSaving(true);
      await addCalvingEvent({
        damId: calvingAnimal.id,
        damName: calvingAnimal.name,
        calvingDate,
        calvingEase: "normal",
        notes: calvingNotes,
        calves: [{ name: calfName, tag: calfTag, sex: calfSex, outcome: "alive" }],
      });
      setCalvingAnimal(null);
      setCalvingNotes("");
      setCalfName("");
      setCalfTag("");
      setSuccessMsg(`Calving recorded for ${calvingAnimal.name}.`);
      await refreshAnimals();
    } catch (error) {
      console.error(error);
      setErrorMsg(error instanceof Error ? error.message : "Failed to record calving.");
    } finally {
      setSaving(false);
    }
  }

  async function handleRecordWeight() {
    if (!weightAnimal) return;
    try {
      setSaving(true);
      await addWeightRecord({
        targetType: "cattle",
        targetId: weightAnimal.id,
        date: weightDate,
        weightKg: Number(weightKg),
        sampleSize: 1,
        notes: weightNotes,
      });
      setWeightAnimal(null);
      setWeightKg("");
      setWeightNotes("");
      setSuccessMsg(`Weight record saved for ${weightAnimal.name}.`);
    } catch (error) {
      console.error(error);
      setErrorMsg(error instanceof Error ? error.message : "Failed to save weight record.");
    } finally {
      setSaving(false);
    }
  }

  async function handleHarvestAnimal() {
    if (!harvestAnimal) return;
    const totalWeightKg = Number(harvestWeightKg);
    const sellingPricePerKg = Number(harvestPricePerKg || 0);
    try {
      setSaving(true);
      await addHarvestRecord({
        targetId: harvestAnimal.id,
        targetName: harvestAnimal.name,
        species: "cattle",
        date: harvestDate,
        countHarvested: 1,
        totalWeightKg,
        averageWeightKg: totalWeightKg,
        sellingPricePerKg,
        totalRevenue: harvestDestination === "sold" ? totalWeightKg * sellingPricePerKg : 0,
        destination: harvestDestination,
        notes: harvestNotes,
      }, harvestIdempotencyKey);
      setHarvestAnimal(null);
      setHarvestWeightKg("");
      setHarvestPricePerKg("");
      setHarvestNotes("");
      setSuccessMsg(`${harvestAnimal.name} sale / harvest recorded.`);
      await refreshAnimals();
    } catch (error) {
      console.error(error);
      setErrorMsg(error instanceof Error ? error.message : "Failed to record sale or harvest.");
    } finally {
      setSaving(false);
    }
  }

  async function actualDelete(id: string) {
    try {
      await deleteLivestock(id);
      setSuccessMsg("Cattle record removed.");
      await refreshAnimals();
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : "Failed to delete cattle record.");
    }
  }

  function handleDelete(id: string, animalName: string) {
    setDeleteConfirm({ id, name: animalName });
  }

  // Filter and sort animals
  const filteredAnimals = useMemo(() => {
    const list = animals.filter((a) => {
      if (categoryFilter === "all") return true;
      const { ageInfo } = getAnimalAgeInfo(a);
      const months = ageInfo.months;
      if (categoryFilter === "calf") return a.category === "calf" || (!a.category && months < 6);
      if (categoryFilter === "heifer") return a.category === "heifer" || (!a.category && months >= 6 && months < 24 && a.sex !== "male");
      if (categoryFilter === "cow") return a.category === "cow" || (!a.category && months >= 24 && a.sex !== "male");
      if (categoryFilter === "bull") return a.category === "bull" || a.sex === "male";
      return true;
    });

    // Sorting by date, NOT formatted string
    return list.sort((a, b) =>
      compareAgeByDate(a.dateOfBirth || a.dateAdded, b.dateOfBirth || b.dateAdded, ageSortOrder)
    );
  }, [animals, categoryFilter, ageSortOrder, popEvents]);

  const heifersForReview = useMemo(() => animals.filter((animal) => {
    const { ageInfo, stageResult } = getAnimalAgeInfo(animal);
    const hasMilkRecords = productionRecords.some((record) => record.targetId === animal.id && record.type === "milk");
    return stageResult.stage === "heifer" && (ageInfo.months >= 24 || hasMilkRecords);
  }), [animals, productionRecords, popEvents]);
  const showCalvingHistoryFields =
    sex === "female" && getCalendarMonthsBetween(dateOfBirth, getNairobiToday()) >= 12;

  return (
    <main className="kf-page">
      <PageHeader
        title="Livestock Management"
        description="Manage your cattle herd through each growth stage from birth to milking."
        actions={
          <Button
            icon={<Plus size={16} />}
            onClick={() => {
              resetForm();
              window.scrollTo({ top: 400, behavior: "smooth" });
            }}
          >
            Add animal
          </Button>
        }
      />

      <div className="kf-stack">
        {/* Visual sector header */}
        <div className="kf-page-hero">
          <div className="kf-page-hero-thumb">
            <img src="/images/card-livestock.jpg" alt="Dairy cattle in pasture" />
          </div>
          <div className="kf-page-hero-content">
            <h2 className="kf-page-hero-title">
              <Beef size={20} strokeWidth={1.8} />
              Cattle Herd Management & Pedigree
            </h2>
            <p className="kf-page-hero-desc">
              Track dairy cows, growing heifers, calves and bulls. Monitor ear tag numbers, dam lineages, and automatic daily age.
            </p>
          </div>
          <div className="kf-page-hero-stats">
            <Badge tone="forest">{animals.length} Registered Cattle</Badge>
            <Badge tone="blue">{countCows} Milking Cows</Badge>
          </div>
        </div>

        {/* Life stage transition alert if calves are old enough */}
        {calvesOldEnough.length > 0 && (
          <Notice tone="info">
            <strong>Growth stage alert:</strong> {calvesOldEnough.length}{" "}
            {calvesOldEnough.length === 1 ? "calf is" : "calves are"} now 6+ months old and ready to move to{" "}
            {calvesOldEnough.some((c) => c.sex === "male") ? "heifers or young bulls" : "heifers"}.
          </Notice>
        )}

        {/* KPI Cards */}
        <div className="kf-grid kf-grid--stats">
          <StatCard
            tone="forest"
            image="/images/farm/cow.webp"
            imageAlt="Total Cattle Herd"
            layout="image-right"
            label="Total Cattle Herd"
            value={animals.length}
            hint="All registered animals"
            onClick={() => setCategoryFilter("all")}
          />
          <StatCard
            tone="blue"
            image="/images/farm/cow.webp"
            imageAlt="Adult Cows"
            layout="image-right"
            label="Adult Cows"
            value={countCows}
            hint="24+ mos · Milking & dry"
            onClick={() => setCategoryFilter("cow")}
          />
          <StatCard
            tone="amber"
            image="/images/farm/calf.webp"
            imageAlt="Calves & Heifers"
            layout="image-right"
            label="Calves & Heifers"
            value={countCalves + countHeifers}
            hint={`${countCalves} calves (0-6m) · ${countHeifers} heifers (6-24m)`}
            onClick={() => setCategoryFilter("heifer")}
          />
          <StatCard
            tone="slate"
            image="/images/farm/cow.webp"
            imageAlt="Bulls"
            layout="image-right"
            label="Bulls"
            value={countBulls}
            hint="Male animals on farm"
            onClick={() => setCategoryFilter("bull")}
          />
        </div>

        {/* Add / Edit Form */}
        <Panel
          title={editingId ? "Edit Cattle Record" : "Add Cattle / Calf / Heifer"}
          subtitle="Age is automatically calculated from birth date and updates daily."
          className="kf-panel--form"
        >
          {errorMsg && <ErrorBanner message={errorMsg} />}
          {successMsg && <Notice tone="success">{successMsg}</Notice>}

          <form onSubmit={handleSubmit}>
            <div className="kf-form-grid">
              <Field label="Animal Name" htmlFor="animalName" required>
                <input
                  id="animalName"
                  type="text"
                  placeholder="e.g. Baraka, Neema, Daisy"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </Field>

              <Field label="Ear Tag Number (Optional)" htmlFor="tagNumber">
                <input
                  id="tagNumber"
                  type="text"
                  placeholder="e.g. KAG-042"
                  value={tagNumber}
                  onChange={(e) => setTagNumber(e.target.value)}
                />
              </Field>

              <Field label="Cattle Category" htmlFor="category" required>
                <select
                  id="category"
                  value={category}
                  onChange={(e) => {
                    const cat = e.target.value as "calf" | "heifer" | "cow" | "bull";
                    setCategory(cat);
                    if (cat === "heifer" || cat === "cow") {
                      setSex("female");
                    } else if (cat === "bull") {
                      setSex("male");
                    }
                  }}
                >
                  <option value="calf">Calf (0 – 6 months)</option>
                  <option value="heifer">Heifer (6 – 24 months)</option>
                  <option value="cow">Adult Cow (24+ months)</option>
                  <option value="bull">Bull / Young Bull</option>
                </select>
              </Field>

              <Field label="Breed" htmlFor="livestockBreed" required>
                <input
                  id="livestockBreed"
                  type="text"
                  list="cattle-breeds"
                  placeholder="e.g. Friesian, Ayrshire, Jersey"
                  value={breed}
                  onChange={(e) => setBreed(e.target.value)}
                  required
                />
                <datalist id="cattle-breeds">
                  <option value="Friesian" />
                  <option value="Ayrshire" />
                  <option value="Jersey" />
                  <option value="Guernsey" />
                  <option value="Sahiwal" />
                  <option value="Boran" />
                  <option value="Crossbreed" />
                </datalist>
              </Field>

              <Field label="Sex" htmlFor="sex">
                <select id="sex" value={sex} onChange={(e) => setSex(e.target.value as "female" | "male")}>
                  <option value="female">Female</option>
                  <option value="male">Male</option>
                </select>
              </Field>

              {showCalvingHistoryFields && (
                <>
                  <Field label="Has this animal calved before?" htmlFor="hasCalvedBefore">
                    <select
                      id="hasCalvedBefore"
                      value={hasCalvedBefore ? "yes" : "no"}
                      onChange={(event) => {
                        const confirmed = event.target.value === "yes";
                        setHasCalvedBefore(confirmed);
                        if (confirmed && !priorCalvings) setPriorCalvings("1");
                        if (!confirmed) {
                          setPriorCalvings("1");
                          setFirstCalvedOn("");
                        }
                      }}
                    >
                      <option value="no">No</option>
                      <option value="yes">Yes</option>
                    </select>
                  </Field>
                  {hasCalvedBefore && (
                    <>
                      <Field label="Number of calvings (optional)" htmlFor="priorCalvings">
                        <input
                          id="priorCalvings"
                          type="number"
                          min="1"
                          max="1000"
                          step="1"
                          value={priorCalvings}
                          onChange={(event) => setPriorCalvings(event.target.value)}
                        />
                      </Field>
                      <Field label="Date of first calving (optional)" htmlFor="firstCalvedOn">
                        <input
                          id="firstCalvedOn"
                          type="date"
                          max={getNairobiToday()}
                          value={firstCalvedOn}
                          onChange={(event) => setFirstCalvedOn(event.target.value)}
                        />
                      </Field>
                    </>
                  )}
                </>
              )}

              {/* Automatic Age Entry Section */}
              <div className="kf-age-registration">
                <div className="kf-age-registration__header">
                  <span className="kf-label">Age Registration Method</span>
                  <div className="kf-age-registration__actions">
                    <Segmented
                      label="Age registration method"
                      layout="equal"
                      value={ageEntryMode}
                      onChange={(value) => {
                        const mode = value as "date" | "age";
                        setAgeEntryMode(mode);
                        if (mode === "date") {
                          setIsBirthDateEstimated(false);
                          return;
                        }
                        setIsBirthDateEstimated(true);
                        setDateOfBirth(
                          estimateBirthDateFromAge(
                            parseFloat(ageVal) || 0,
                            ageUnit,
                            dateAdded || getNairobiToday()
                          )
                        );
                      }}
                      options={[
                        { value: "date", label: "Exact date of birth", icon: <Calendar size={14} /> },
                        { value: "age", label: "Age when registered", icon: <Clock size={14} /> },
                      ]}
                    />
                  </div>
                </div>

                {ageEntryMode === "date" ? (
                  <Field label="Date of Birth" htmlFor="dateOfBirth" required>
                    <input
                      id="dateOfBirth"
                      type="date"
                      value={dateOfBirth}
                      onChange={(e) => {
                        setDateOfBirth(e.target.value);
                        setIsBirthDateEstimated(false);
                      }}
                      required
                    />
                  </Field>
                ) : (
                  <div className="kf-age-registration__fields">
                    <Field label="Age Value" htmlFor="ageVal" required>
                      <input
                        id="ageVal"
                        type="number"
                        step="0.5"
                        min="0"
                        placeholder="e.g. 3"
                        value={ageVal}
                        onChange={(e) => setAgeVal(e.target.value)}
                        required
                      />
                    </Field>
                    <Field label="Unit" htmlFor="ageUnit" required>
                      <select
                        id="ageUnit"
                        value={ageUnit}
                        onChange={(e) => setAgeUnit(e.target.value as "days" | "weeks" | "months" | "years")}
                      >
                        <option value="days">Days</option>
                        <option value="weeks">Weeks</option>
                        <option value="months">Months (e.g. 3 months)</option>
                        <option value="years">Years (e.g. 2.5 years)</option>
                      </select>
                    </Field>
                  </div>
                )}

                <div style={{ fontSize: 12, marginTop: 6, color: "var(--kf-text-muted)" }}>
                  {isBirthDateEstimated ? (
                    <span style={{ color: "var(--kf-warning, #d97706)" }}>
                      Estimated birth date: <strong>{dateOfBirth || "—"}</strong> (Marked estimated · Age will update automatically every day)
                    </span>
                  ) : (
                    <span>
                      Birth date: <strong>{dateOfBirth || "—"}</strong> (Age will update automatically every day)
                    </span>
                  )}
                </div>
              </div>

              <Field label="Date Added to Herd" htmlFor="livestockDateAdded">
                <input
                  id="livestockDateAdded"
                  type="date"
                  value={dateAdded}
                  onChange={(e) => setDateAdded(e.target.value)}
                />
              </Field>

              <Field label="Mother / Dam Tag or Name (Optional)" htmlFor="damId">
                <input
                  id="damId"
                  type="text"
                  placeholder="e.g. Neema (KAG-012)"
                  value={damId}
                  onChange={(e) => setDamId(e.target.value)}
                />
              </Field>

              <Field label="Observations / Health Status" htmlFor="livestockNotes">
                <input
                  id="livestockNotes"
                  type="text"
                  placeholder="e.g. Dewormed, high milk yielder, weaned"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </Field>
            </div>

            <div className="kf-form-actions kf-form-actions--sticky">
              {editingId && (
                <Button variant="ghost" type="button" onClick={resetForm}>
                  Cancel Edit
                </Button>
              )}
              <Button type="submit" loading={saving}>
                {editingId ? "Update Cattle Record" : "Save Cattle Record"}
              </Button>
            </div>
          </form>
        </Panel>

        {/* Herd Table */}
        <Panel
          title={`Cattle Herd Inventory (${animals.length})`}
          subtitle="Age updates automatically every day. Click header to sort by age."
          actions={
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <Button variant="ghost" size="sm" onClick={openCowReview}>
                Review cows ({heifersForReview.length})
              </Button>
              <Segmented
                label="Filter by category"
                options={CATEGORY_OPTIONS}
                value={categoryFilter}
                onChange={setCategoryFilter}
              />
            </div>
          }
        >
          {loading ? (
            <EmptyState title="Loading livestock records…" description="Fetching records from database." />
          ) : filteredAnimals.length === 0 ? (
            <EmptyState
              icon={<Beef size={26} />}
              title="No cattle found"
              description="Add your calves, heifers, and cows using the form above."
            />
          ) : (
            <div className="kf-table-wrap kf-livestock-table-wrap">
              <div className="kf-mobile-sort-controls">
                <button
                  type="button"
                  className="kf-mobile-sort-button"
                  onClick={() => setAgeSortOrder(ageSortOrder === "asc" ? "desc" : "asc")}
                  aria-label={`Sort by age, currently ${ageSortOrder === "asc" ? "ascending" : "descending"}. Activate to reverse.`}
                >
                  Sort by age: {ageSortOrder === "asc" ? "ascending" : "descending"}
                </button>
              </div>
              <table className="kf-table kf-livestock-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Tag #</th>
                    <th>Breed</th>
                    <th>Category</th>
                    <th>Sex</th>
                    <th aria-sort={ageSortOrder === "asc" ? "ascending" : "descending"}>
                      <button
                        type="button"
                        className="kf-table-sort-button"
                        onClick={() => setAgeSortOrder(ageSortOrder === "asc" ? "desc" : "asc")}
                        title="Sort by age"
                      >
                        Age &amp; Stage <span aria-hidden="true">{ageSortOrder === "asc" ? "▲" : "▼"}</span>
                      </button>
                    </th>
                    <th>Date Added</th>
                    <th>Notes</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredAnimals.map((a) => {
                    const { ageInfo, stageResult } = getAnimalAgeInfo(a);
                    const meatTrack = ["bull", "young_bull", "steer"].includes(stageResult.stage) &&
                      (!a.status || a.status === "active");

                    return (
                      <tr key={a.id}>
                        <td data-label="Animal">
                          <div className="kf-mobile-card-heading">
                            <strong>{a.name}</strong>
                            <span className="kf-mobile-row-badge"><Badge tone={stageResult.tone}>{stageResult.stageLabel}</Badge></span>
                          </div>
                        </td>
                        <td className="kf-livestock-nowrap" data-label="Tag">
                          <span style={{ fontFamily: "monospace" }}>
                            {a.tagNumber || `#${a.id.slice(0, 6)}`}
                          </span>
                        </td>
                        <td className="kf-livestock-nowrap" data-label="Breed">{a.breed}</td>
                        <td className="kf-livestock-nowrap" data-label="Category">
                          <Badge tone={stageResult.tone}>
                            {stageResult.stageLabel}
                          </Badge>
                          {stageResult.stage === "heifer" && ageInfo.months >= LIFE_STAGE_CONFIG.cattle.likelyCowReviewMonths && (
                            <span title="Age suggests cow status, but confirm calving history before enabling milk.">
                              <Badge tone="amber">Likely a cow: confirm</Badge>
                            </span>
                          )}
                        </td>
                        <td className="kf-livestock-nowrap" data-label="Sex">{a.sex === "male" ? "Male" : a.sex === "female" ? "Female" : "—"}</td>
                        <td data-label="Age & Stage">
                          <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                              <strong>{ageInfo.formatted}</strong>
                              <Badge tone={stageResult.tone}>{stageResult.stageLabel}</Badge>
                            </div>
                            {a.isBirthDateEstimated && (
                              <span
                                style={{
                                  fontSize: 10,
                                  color: "var(--kf-warning, #d97706)",
                                  background: "rgba(245, 158, 11, 0.12)",
                                  padding: "1px 5px",
                                  borderRadius: 4,
                                  width: "fit-content",
                                }}
                              >
                                Estimated · Please confirm birth date
                              </span>
                            )}
                          </div>
                        </td>
                        <td data-label="Date Added">{a.dateAdded ? a.dateAdded.slice(0, 10) : "—"}</td>
                        <td className="kf-livestock-notes" data-label="Notes">
                          {a.notes ? (
                            <span style={{ fontSize: 12, color: "var(--kf-text-muted)" }}>{a.notes}</span>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td data-label="Actions">
                          <div className="kf-actions-cell">
                            {meatTrack ? (
                              <>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => {
                                    setWeightDate(getNairobiToday());
                                    setWeightAnimal(a);
                                  }}
                                >
                                  Record Weight
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => {
                                    setHarvestDate(getNairobiToday());
                                    setHarvestDestination("sold");
                                    setHarvestIdempotencyKey(globalThis.crypto.randomUUID());
                                    setHarvestAnimal(a);
                                  }}
                                >
                                  Record Sale / Harvest
                                </Button>
                              </>
                            ) : stageResult.canRecordMilk ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                icon={<Milk size={13} />}
                                onClick={() => setProductionAnimal(a)}
                              >
                                Milk Production
                              </Button>
                            ) : stageResult.stage === "heifer" ? (
                              <span
                                title="Milk recording is enabled after a calving event or confirmed prior calving. Age alone never promotes an animal."
                                style={{ fontSize: 12, color: "var(--kf-text-muted)", whiteSpace: "nowrap" }}
                              >
                                Milk starts after first calving
                              </span>
                            ) : null}
                            {!meatTrack && stageResult.canRecordCalving && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  setCalvingDate(getNairobiToday());
                                  setCalvingAnimal(a);
                                }}
                              >
                                Record Calving
                              </Button>
                            )}
                            {stageResult.stage === "heifer" &&
                              ageInfo.months >= LIFE_STAGE_CONFIG.cattle.likelyCowReviewMonths && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => {
                                    setConfirmationCount(String(a.priorCalvings || 1));
                                    setConfirmationDate(a.firstCalvedOn || "");
                                    setConfirmAnimal(a);
                                  }}
                                >
                                  Confirm as Cow
                                </Button>
                              )}
                            <IconButton
                              label="Edit"
                              icon={<Pencil size={16} />}
                              onClick={() => startEdit(a)}
                            />
                            <IconButton
                              label={popEvents.some((event) => event.targetId === a.id) || (a.status && a.status !== "active") ? "Reconcile population history before deleting" : "Delete"}
                              variant="danger"
                              icon={<Trash2 size={16} />}
                              disabled={popEvents.some((event) => event.targetId === a.id) || (a.status !== undefined && a.status !== "active")}
                              onClick={() => handleDelete(a.id, a.name)}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>

      {/* Delete confirmation modal */}
      <Modal
        open={!!deleteConfirm}
        onClose={() => setDeleteConfirm(null)}
        title="Delete animal?"
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteConfirm(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={async () => {
                if (deleteConfirm) {
                  await actualDelete(deleteConfirm.id);
                  setDeleteConfirm(null);
                }
              }}
            >
              Delete
            </Button>
          </>
        }
      >
        <p>Are you sure you want to delete '{deleteConfirm?.name}'? This cannot be undone.</p>
      </Modal>

      <Modal
        open={!!confirmAnimal}
        onClose={() => setConfirmAnimal(null)}
        title={`Confirm ${confirmAnimal?.name} as a Cow`}
        subtitle="This is an explicit confirmation; age alone will not enable milk recording."
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmAnimal(null)}>Cancel</Button>
            <Button
              loading={saving}
              onClick={() => confirmAnimal && saveConfirmations([{
                livestockId: confirmAnimal.id,
                priorCalvings: Math.max(1, Number(confirmationCount) || 1),
                ...(confirmationDate ? { firstCalvedOn: confirmationDate } : {}),
              }])}
            >
              Confirm as Cow
            </Button>
          </>
        }
      >
        <div className="kf-form-grid">
          <Field label="Number of calvings" htmlFor="confirmationCount">
            <input
              id="confirmationCount"
              type="number"
              min="1"
              max="1000"
              step="1"
              value={confirmationCount}
              onChange={(event) => setConfirmationCount(event.target.value)}
            />
          </Field>
          <Field label="Date of first calving (optional)" htmlFor="confirmationDate">
            <input
              id="confirmationDate"
              type="date"
              max={getNairobiToday()}
              value={confirmationDate}
              onChange={(event) => setConfirmationDate(event.target.value)}
            />
          </Field>
        </div>
      </Modal>

      <Modal
        open={reviewOpen}
        onClose={() => setReviewOpen(false)}
        title="Review cows"
        subtitle="Select only animals you confirm have calved. Nothing is changed until you save."
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setReviewOpen(false)}>Cancel</Button>
            <Button
              loading={saving}
              disabled={!heifersForReview.some((animal) => reviewChecked[animal.id])}
              onClick={() => saveConfirmations(heifersForReview
                .filter((animal) => reviewChecked[animal.id])
                .map((animal) => ({
                  livestockId: animal.id,
                  priorCalvings: Math.max(1, Number(reviewCounts[animal.id]) || 1),
                  ...(reviewDates[animal.id] ? { firstCalvedOn: reviewDates[animal.id] } : {}),
                })))}
            >
              Save selected
            </Button>
          </>
        }
      >
        {heifersForReview.length === 0 ? (
          <EmptyState title="No cows need review" description="No heifers meet the age or milk-record criteria." />
        ) : (
          <div className="kf-stack">
            {heifersForReview.map((animal) => {
              const priorPromotion = Boolean(animal.notes && /promoted to cow/i.test(animal.notes) && !animal.hasCalved);
              return (
                <div key={animal.id} className="kf-panel" style={{ padding: 12 }}>
                  <label style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                    <input
                      type="checkbox"
                      checked={Boolean(reviewChecked[animal.id])}
                      onChange={(event) => setReviewChecked((current) => ({ ...current, [animal.id]: event.target.checked }))}
                    />
                    <span>
                      <strong>{animal.name}</strong> · {animal.breed} · {formatAnimalAge(animal.dateOfBirth, "cattle", { legacyAgeYears: animal.ageYears }).formatted}
                      {priorPromotion && (
                        <span style={{ display: "block", color: "var(--kf-warning, #d97706)", fontSize: 12 }}>
                          Old “Promoted to COW” note — confirmation is pre-checked; verify before saving.
                        </span>
                      )}
                    </span>
                  </label>
                  <div className="kf-form-grid" style={{ marginTop: 10 }}>
                    <Field label="Number of calvings" htmlFor={`review-count-${animal.id}`}>
                      <input
                        id={`review-count-${animal.id}`}
                        type="number"
                        min="1"
                        max="1000"
                        step="1"
                        value={reviewCounts[animal.id] || "1"}
                        onChange={(event) => setReviewCounts((current) => ({ ...current, [animal.id]: event.target.value }))}
                      />
                    </Field>
                    <Field label="Date of first calving (optional)" htmlFor={`review-date-${animal.id}`}>
                      <input
                        id={`review-date-${animal.id}`}
                        type="date"
                        max={getNairobiToday()}
                        value={reviewDates[animal.id] || ""}
                        onChange={(event) => setReviewDates((current) => ({ ...current, [animal.id]: event.target.value }))}
                      />
                    </Field>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Modal>

      <Modal
        open={!!calvingAnimal}
        onClose={() => setCalvingAnimal(null)}
        title={`Record Calving${calvingAnimal ? ` — ${calvingAnimal.name}` : ""}`}
        subtitle="This records the calving event and offspring through the existing population ledger."
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCalvingAnimal(null)}>Cancel</Button>
            <Button loading={saving} onClick={handleRecordCalving}>Save calving</Button>
          </>
        }
      >
        <div className="kf-form-grid">
          <Field label="Calving date" htmlFor="calvingDate" required>
            <input
              id="calvingDate"
              type="date"
              value={calvingDate}
              max={getNairobiToday()}
              onChange={(event) => setCalvingDate(event.target.value)}
              required
            />
          </Field>
          <Field label="Calf name (optional)" htmlFor="calfName">
            <input id="calfName" value={calfName} onChange={(event) => setCalfName(event.target.value)} />
          </Field>
          <Field label="Calf tag (optional)" htmlFor="calfTag">
            <input id="calfTag" value={calfTag} onChange={(event) => setCalfTag(event.target.value)} />
          </Field>
          <Field label="Calf sex" htmlFor="calfSex" required>
            <select id="calfSex" value={calfSex} onChange={(event) => setCalfSex(event.target.value as "female" | "male")}>
              <option value="female">Female</option>
              <option value="male">Male</option>
            </select>
          </Field>
          <Field label="Notes (optional)" htmlFor="calvingNotes" span="full">
            <input id="calvingNotes" value={calvingNotes} onChange={(event) => setCalvingNotes(event.target.value)} />
          </Field>
        </div>
      </Modal>

      <Modal
        open={!!weightAnimal}
        onClose={() => setWeightAnimal(null)}
        title={`Record Weight${weightAnimal ? ` — ${weightAnimal.name}` : ""}`}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setWeightAnimal(null)}>Cancel</Button>
            <Button loading={saving} disabled={!weightKg || Number(weightKg) <= 0} onClick={handleRecordWeight}>
              Save weight
            </Button>
          </>
        }
      >
        <div className="kf-form-grid">
          <Field label="Date" htmlFor="cattleWeightDate" required>
            <input id="cattleWeightDate" type="date" max={getNairobiToday()} value={weightDate} onChange={(event) => setWeightDate(event.target.value)} />
          </Field>
          <Field label="Weight (kg)" htmlFor="cattleWeightKg" required>
            <input id="cattleWeightKg" type="number" min="0.01" step="0.01" value={weightKg} onChange={(event) => setWeightKg(event.target.value)} />
          </Field>
          <Field label="Notes (optional)" htmlFor="cattleWeightNotes" span="full">
            <input id="cattleWeightNotes" value={weightNotes} onChange={(event) => setWeightNotes(event.target.value)} />
          </Field>
        </div>
      </Modal>

      <Modal
        open={!!harvestAnimal}
        onClose={() => setHarvestAnimal(null)}
        title={`Record Sale / Harvest${harvestAnimal ? ` — ${harvestAnimal.name}` : ""}`}
        subtitle="This records one animal through the transactional population ledger."
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setHarvestAnimal(null)}>Cancel</Button>
            <Button loading={saving} disabled={!harvestWeightKg || Number(harvestWeightKg) <= 0} onClick={handleHarvestAnimal}>
              Save sale / harvest
            </Button>
          </>
        }
      >
        <div className="kf-form-grid">
          <Field label="Date" htmlFor="animalHarvestDate" required>
            <input id="animalHarvestDate" type="date" max={getNairobiToday()} value={harvestDate} onChange={(event) => setHarvestDate(event.target.value)} />
          </Field>
          <Field label="Total weight (kg)" htmlFor="animalHarvestWeight" required>
            <input id="animalHarvestWeight" type="number" min="0.01" step="0.01" value={harvestWeightKg} onChange={(event) => setHarvestWeightKg(event.target.value)} />
          </Field>
          <Field label="Destination" htmlFor="animalHarvestDestination" required>
            <select id="animalHarvestDestination" value={harvestDestination} onChange={(event) => setHarvestDestination(event.target.value as "sold" | "home_use" | "slaughtered")}>
              <option value="sold">Sold</option>
              <option value="home_use">Home consumption</option>
              <option value="slaughtered">Slaughtered</option>
            </select>
          </Field>
          <Field label="Price per kg (optional)" htmlFor="animalHarvestPrice">
            <input id="animalHarvestPrice" type="number" min="0" step="0.01" value={harvestPricePerKg} onChange={(event) => setHarvestPricePerKg(event.target.value)} />
          </Field>
          <Field label="Notes (optional)" htmlFor="animalHarvestNotes" span="full">
            <input id="animalHarvestNotes" value={harvestNotes} onChange={(event) => setHarvestNotes(event.target.value)} />
          </Field>
        </div>
      </Modal>

      {/* Individual Animal Production Modal */}
      {productionAnimal && (
        <AnimalProductionModal
          open={!!productionAnimal}
          onClose={() => setProductionAnimal(null)}
          target={{ type: "cattle", animal: productionAnimal }}
          records={productionRecords}
          onRecordSaved={refreshAnimals}
          allLivestock={animals}
        />
      )}
    </main>
  );
}
