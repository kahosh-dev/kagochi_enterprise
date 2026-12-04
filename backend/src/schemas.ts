import { z } from "zod";
import type { RecordValues, ResourceName } from "./store.js";
import {
  estimateBirthDateFromAge,
  getWeeksBetween,
  getCalendarMonthsBetween,
  getNairobiToday,
} from "./age.js";

function isRealDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/*
 * Dates are stored as YYYY-MM-DD. A full ISO timestamp is accepted and cut to
 * its date part. Population and farm records cannot be dated after today in Nairobi.
 */
export const isoDate = z.preprocess(
  (value) => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) ? value.slice(0, 10) : value),
  z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the date format YYYY-MM-DD.")
    .refine(isRealDate, "Enter a real calendar date.")
    .refine((value) => value >= "2000-01-01", "Date is too far in the past.")
    .refine((value) => value <= getNairobiToday(), "Date cannot be in the future.")
);

export const futureOrPastIsoDate = z.preprocess(
  (value) => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) ? value.slice(0, 10) : value),
  z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the date format YYYY-MM-DD.")
    .refine(isRealDate, "Enter a real calendar date.")
    .refine((value) => value >= "2000-01-01", "Date is too far in the past.")
);

const text = (max: number) =>
  z.string().trim().min(1, "This field is required.").max(max, `Use at most ${max} characters.`);

export const PRODUCTION_UNITS = { eggs: ["pieces", "trays"], milk: ["litres"] } as const;
export const FEED_UNITS = ["kg", "g", "litres", "bags", "bales", "wheelbarrows"] as const;

export const poultrySchema = z
  .object({
    breed: text(100),
    purpose: text(100),
    initialCount: z.number().int().min(1, "Initial count must be at least 1.").max(1_000_000),
    currentCount: z.number().int().min(0, "Current count cannot be negative.").max(1_000_000),
    ageWeeks: z.number().int().min(0).max(520).optional(),
    dateAdded: isoDate,
    stage: z.string().trim().max(50).default("adult"),
    source: z.string().trim().max(100).default(""),
    purchasePrice: z.number().min(0).max(10_000_000).default(0),
    notes: z.string().trim().max(500).default(""),
    hatchDate: z.string().trim().max(50).optional().default(""),
    isHatchDateEstimated: z.union([z.boolean(), z.number()]).optional().default(false),
  })
  .refine((data) => data.currentCount <= data.initialCount, {
    message: "Current count cannot be greater than the initial count.",
    path: ["currentCount"],
  });

export const livestockSchema = z.object({
  name: text(100),
  type: text(50),
  breed: text(100),
  ageYears: z.number().min(0).max(40).optional(),
  dateAdded: isoDate,
  category: z.enum(["calf", "heifer", "cow", "bull"]).default("cow"),
  tagNumber: z.string().trim().max(50).default(""),
  sex: z.enum(["female", "male"]).default("female"),
  damId: z.string().trim().max(100).default(""),
  status: z.enum(["active", "sold", "transferred", "deceased"]).default("active"),
  notes: z.string().trim().max(500).default(""),
  dateOfBirth: z.string().trim().max(50).optional().default(""),
  isBirthDateEstimated: z.union([z.boolean(), z.number()]).optional().default(false),
  hasCalved: z.union([z.boolean(), z.number()]).optional().default(false),
  priorCalvings: z.number().int().min(0).max(1000).optional(),
  firstCalvedOn: z.union([isoDate, z.literal("")]).optional(),
});

const calvingConfirmationSchema = z.object({
  livestockId: text(100),
  priorCalvings: z.number().int().min(1, "Number of calvings must be at least one.").max(1000).default(1),
  firstCalvedOn: isoDate.optional(),
});

export const livestockCalvingConfirmationsSchema = z
  .object({
    confirmations: z.array(calvingConfirmationSchema).min(1).max(500),
  })
  .refine(
    (data) => new Set(data.confirmations.map((item) => item.livestockId)).size === data.confirmations.length,
    { message: "Each animal can only be confirmed once per request.", path: ["confirmations"] },
  );

export const productionSchema = z
  .object({
    type: z.enum(["eggs", "milk"], "Production type must be eggs or milk."),
    quantity: z.number().positive("Quantity must be greater than zero.").max(10_000_000),
    unit: z.string().trim(),
    date: isoDate,
    destination: z.enum(["produced", "sold", "home_use", "damaged"]).default("produced"),
    sellingPrice: z.number().min(0).max(1_000_000_000).default(0),
    animalType: z.string().trim().max(100).default(""),
    groupName: z.string().trim().max(100).default(""),
    targetId: z.string().trim().max(100).default(""),
    notes: z.string().trim().max(500).default(""),
  })
  .refine((data) => (PRODUCTION_UNITS[data.type] as readonly string[]).includes(data.unit), {
    message: "Unit is not valid for this production type (eggs: pieces or trays; milk: litres).",
    path: ["unit"],
  });

export const feedingSchema = z.object({
  animalType: text(100),
  feedType: text(100),
  quantity: z.number().positive("Quantity must be greater than zero.").max(10_000_000),
  unit: z.enum(FEED_UNITS, "Unit must be kg, g, litres or bags."),
  kgPerUnitOverride: z.number().positive().max(100_000).nullable().optional(),
  date: isoDate,
  cost: z.number().min(0).max(100_000_000).default(0),
  supplier: z.string().trim().max(100).default(""),
  groupName: z.string().trim().max(100).default(""),
  notes: z.string().trim().max(500).default(""),
});

export const expenseSchema = z.object({
  category: text(100),
  description: text(300),
  amount: z.number().positive("Amount must be greater than zero.").max(1_000_000_000),
  date: isoDate,
});

export const incomeSchema = z.object({
  category: text(100),
  description: text(300),
  amount: z.number().positive("Amount must be greater than zero.").max(1_000_000_000),
  date: isoDate,
  quantity: z.number().min(0).max(10_000_000).default(0),
  unit: z.string().trim().max(50).default(""),
});

export const vaccinationSchema = z.object({
  species: z.enum(["poultry", "cattle"]),
  targetType: z.string().trim().max(50).default(""),
  targetId: z.string().trim().max(100).default(""),
  targetName: text(100),
  vaccineName: text(100),
  disease: z.string().trim().max(100).default(""),
  dateAdministered: z.string().trim().max(50).default(""),
  dateDue: futureOrPastIsoDate,
  dose: z.string().trim().max(50).default(""),
  administeredBy: z.string().trim().max(100).default(""),
  status: z.enum(["scheduled", "due", "due_today", "completed", "overdue", "upcoming", "cancelled"]).default("scheduled"),
  countVaccinated: z.number().int().min(0).max(1_000_000).default(0),
  notes: z.string().trim().max(500).default(""),
});

export const vaccinationScheduleSchema = z.object({
  species: z.enum(["poultry", "cattle"]),
  category: text(100),
  vaccineName: text(100),
  targetDisease: text(100),
  ageDaysDue: z.number().int().min(0).max(3650),
  boosterIntervalDays: z.number().int().min(0).max(3650).default(0),
  notes: z.string().trim().max(500).default(""),
});

export const vaccineSchema = z.object({
  species: z.enum(["poultry", "cattle"]),
  name: text(150),
  disease: text(150),
  defaultMethod: z.string().trim().max(150).default(""),
  notes: z.string().trim().max(500).default(""),
  isActive: z.union([z.boolean(), z.number()]).optional().default(1),
});

export const feedTypeSchema = z.object({
  animalType: z.enum(["poultry", "cattle", "Poultry", "Cattle"]),
  category: text(100),
  name: text(150),
  defaultUnit: z.enum(FEED_UNITS).default("kg"),
  kgPerUnit: z.number().positive().max(100_000).nullable().optional(),
  isActive: z.union([z.boolean(), z.number()]).optional().default(1),
});

export const calfRegistrationSchema = z.object({
  name: z.string().trim().max(150).optional().default(""),
  tag: z.string().trim().max(50).optional().default(""),
  sex: z.enum(["female", "male"]).default("female"),
  outcome: z.enum(["alive", "stillborn"]).default("alive"),
});

export const meatProductionSchema = z.object({
  targetId: text(100),
  targetName: text(150),
  species: z.enum(["poultry", "cattle"]).default("poultry"),
  date: isoDate,
  countHarvested: z.number().int().min(1).max(1_000_000),
  totalWeightKg: z.number().min(0).max(1_000_000).default(0),
  averageWeightKg: z.number().min(0).max(1_000).default(0),
  sellingPricePerKg: z.number().min(0).max(10_000).default(0),
  totalRevenue: z.number().min(0).max(1_000_000_000).default(0),
  destination: z.enum(["sold", "home_use", "processing", "slaughtered"]).default("sold"),
  notes: z.string().trim().max(500).default(""),
  recordIncome: z.boolean().default(false),
}).refine(
  (data) => !data.recordIncome || (data.destination === "sold" && data.sellingPricePerKg > 0),
  { message: "Income can only be recorded for a sold harvest with a price.", path: ["recordIncome"] },
);

export const weightRecordSchema = z.object({
  targetType: z.enum(["cattle", "poultry"]),
  targetId: text(100),
  date: isoDate,
  weightKg: z.number().positive("Weight must be greater than zero.").max(100_000),
  sampleSize: z.number().int().min(1).max(100_000).default(1),
  notes: z.string().trim().max(500).default(""),
});

export const calvingEventSchema = z.object({
  damId: text(100),
  damName: text(150),
  calfId: z.string().trim().max(100).optional().default(""),
  calfName: z.string().trim().max(150).default(""),
  calfSex: z.enum(["female", "male"]).default("female"),
  calvingDate: isoDate,
  calvingEase: z.enum(["easy", "normal", "difficult", "assisted"]).default("normal"),
  notes: z.string().trim().max(500).default(""),
  createdAt: isoDate.optional(),
  calves: z.array(calfRegistrationSchema).min(1).max(3).default([
    { name: "", tag: "", sex: "female", outcome: "alive" },
  ]),
});

/* ---- Population events (new from main) ---- */
export const populationEventSchema = z.object({
  species:    z.enum(["poultry", "cattle"]),
  targetId:   z.string().trim().min(1).max(100),
  targetName: text(150),
  eventType:  z.enum(["addition", "death", "sale", "transfer_in", "transfer_out"]),
  count:      z.number().int().min(1, "Count must be at least 1.").max(100_000),
  date:       isoDate,
  reason:     z.string().trim().max(300).default(""),
  notes:      z.string().trim().max(500).default(""),
});

export const mortalityQuerySchema = z.object({
  species:  z.enum(["poultry", "cattle"]).optional(),
  targetId: z.string().trim().max(100).optional(),
  from:     isoDate.optional(),
  to:       isoDate.optional(),
  period:   z.enum(["daily", "weekly", "monthly", "yearly"]).default("daily"),
});

export const survivorQuerySchema = z.object({
  species:  z.enum(["poultry", "cattle"]).optional(),
  targetId: z.string().trim().max(100).optional(),
});

interface ResourceDefinition {
  label: string;
  schema: z.ZodType;
  toColumns: (data: never) => RecordValues;
}

export const resourceDefinitions: Record<ResourceName, ResourceDefinition> = {
  poultry: {
    label: "Poultry batch",
    schema: poultrySchema,
    toColumns: (d: z.infer<typeof poultrySchema>) => {
      let hatchDate = d.hatchDate ? d.hatchDate.slice(0, 10) : "";
      let isEstimated = Boolean(d.isHatchDateEstimated) ? 1 : 0;
      if (!hatchDate && d.ageWeeks !== undefined) {
        hatchDate = estimateBirthDateFromAge(d.ageWeeks, "weeks", d.dateAdded);
        isEstimated = 1;
      }
      const calcAgeWeeks = hatchDate
        ? getWeeksBetween(hatchDate, getNairobiToday())
        : (d.ageWeeks ?? 0);

      return {
        breed: d.breed,
        purpose: d.purpose,
        initial_count: d.initialCount,
        current_count: d.currentCount,
        age_weeks: calcAgeWeeks,
        date_added: d.dateAdded,
        stage: d.stage ?? "adult",
        source: d.source ?? "",
        purchase_price: d.purchasePrice ?? 0,
        notes: d.notes ?? "",
        hatch_date: hatchDate,
        is_hatch_date_estimated: isEstimated,
      };
    },
  },
  livestock: {
    label: "Livestock record",
    schema: livestockSchema,
    toColumns: (d: z.infer<typeof livestockSchema>) => {
      let dateOfBirth = d.dateOfBirth ? d.dateOfBirth.slice(0, 10) : "";
      let isEstimated = Boolean(d.isBirthDateEstimated) ? 1 : 0;
      if (!dateOfBirth && d.ageYears !== undefined) {
        dateOfBirth = estimateBirthDateFromAge(d.ageYears, "years", d.dateAdded);
        isEstimated = 1;
      }
      const calcAgeYears = dateOfBirth
        ? Math.round((getCalendarMonthsBetween(dateOfBirth, getNairobiToday()) / 12) * 10) / 10
        : (d.ageYears ?? 0);

      return {
        name: d.name,
        type: d.type,
        breed: d.breed,
        age_years: calcAgeYears,
        date_added: d.dateAdded,
        category: d.category ?? "cow",
        tag_number: d.tagNumber ?? "",
        sex: d.sex ?? "female",
        dam_id: d.damId ?? "",
        status: d.status ?? "active",
        notes: d.notes ?? "",
        date_of_birth: dateOfBirth,
        is_birth_date_estimated: isEstimated,
        has_calved: 0,
        prior_calvings: d.priorCalvings ?? 0,
        first_calved_on: d.firstCalvedOn || "",
      };
    },
  },
  production: {
    label: "Production record",
    schema: productionSchema,
    toColumns: (d: z.infer<typeof productionSchema>) => ({
      type: d.type,
      quantity: d.quantity,
      unit: d.unit,
      date: d.date,
      destination: d.destination ?? "produced",
      selling_price: d.sellingPrice ?? 0,
      notes: d.notes ?? "",
      animal_type: d.animalType ?? "",
      group_name: d.groupName ?? "",
      target_id: d.targetId ?? "",
    }),
  },
  feeding: {
    label: "Feeding record",
    schema: feedingSchema,
    toColumns: (d: z.infer<typeof feedingSchema>) => ({
      animal_type: d.animalType,
      feed_type: d.feedType,
      quantity: d.quantity,
      unit: d.unit,
      date: d.date,
      cost: d.cost ?? 0,
      supplier: d.supplier ?? "",
      notes: d.notes ?? "",
      group_name: d.groupName ?? "",
      kg_per_unit_override: d.kgPerUnitOverride ?? null,
    }),
  },
  expenses: {
    label: "Expense record",
    schema: expenseSchema,
    toColumns: (d: z.infer<typeof expenseSchema>) => ({
      category: d.category,
      description: d.description,
      amount: d.amount,
      date: d.date,
    }),
  },
  income: {
    label: "Income record",
    schema: incomeSchema,
    toColumns: (d: z.infer<typeof incomeSchema>) => ({
      category: d.category,
      description: d.description,
      amount: d.amount,
      date: d.date,
      quantity: d.quantity ?? 0,
      unit: d.unit ?? "",
    }),
  },
  vaccinations: {
    label: "Vaccination record",
    schema: vaccinationSchema,
    toColumns: (d: z.infer<typeof vaccinationSchema>) => ({
      species: d.species,
      target_type: d.targetType ?? "",
      target_id: d.targetId ?? "",
      target_name: d.targetName,
      vaccine_name: d.vaccineName,
      disease: d.disease ?? "",
      date_administered: d.dateAdministered ?? "",
      date_due: d.dateDue,
      dose: d.dose ?? "",
      administered_by: d.administeredBy ?? "",
      status: d.status ?? "scheduled",
      count_vaccinated: d.countVaccinated ?? 0,
      notes: d.notes ?? "",
    }),
  },
  vaccination_schedules: {
    label: "Vaccination schedule",
    schema: vaccinationScheduleSchema,
    toColumns: (d: z.infer<typeof vaccinationScheduleSchema>) => ({
      species: d.species,
      category: d.category,
      vaccine_name: d.vaccineName,
      target_disease: d.targetDisease,
      age_days_due: d.ageDaysDue,
      booster_interval_days: d.boosterIntervalDays ?? 0,
      notes: d.notes ?? "",
    }),
  },
  vaccines: {
    label: "Vaccine",
    schema: vaccineSchema,
    toColumns: (d: z.infer<typeof vaccineSchema>) => ({
      species: d.species,
      name: d.name,
      disease: d.disease,
      default_method: d.defaultMethod ?? "",
      notes: d.notes ?? "",
      is_active: d.isActive === false || d.isActive === 0 ? 0 : 1,
    }),
  },
  feed_types: {
    label: "Feed type",
    schema: feedTypeSchema,
    toColumns: (d: z.infer<typeof feedTypeSchema>) => ({
      animal_type: d.animalType.toLowerCase(),
      category: d.category,
      name: d.name,
      default_unit: d.defaultUnit ?? "kg",
      kg_per_unit: d.kgPerUnit ?? null,
      is_active: d.isActive === false || d.isActive === 0 ? 0 : 1,
    }),
  },
  meat_production: {
    label: "Meat production record",
    schema: meatProductionSchema,
    toColumns: (d: any) => ({
      target_id: d.targetId,
      target_name: d.targetName,
      species: d.species ?? "poultry",
      date: d.date,
      count_harvested: d.countHarvested ?? 0,
      total_weight_kg: d.totalWeightKg ?? 0,
      average_weight_kg: d.averageWeightKg ?? 0,
      selling_price_per_kg: d.sellingPricePerKg ?? 0,
      total_revenue: d.totalRevenue ?? 0,
      destination: d.destination ?? "sold",
      notes: d.notes ?? "",
      event_id: "",
      idempotency_key: "",
      income_id: "",
    }),
  },
  weight_records: {
    label: "Weight record",
    schema: weightRecordSchema,
    toColumns: (d: z.infer<typeof weightRecordSchema>) => ({
      target_type: d.targetType,
      target_id: d.targetId,
      date: d.date,
      weight_kg: d.weightKg,
      sample_size: d.sampleSize,
      notes: d.notes,
    }),
  },
  calving_events: {
    label: "Calving event",
    schema: calvingEventSchema,
    toColumns: (d: any) => ({
      dam_id: d.damId,
      dam_name: d.damName,
      calf_id: d.calfId ?? "",
      calf_name: d.calfName ?? "",
      calf_sex: d.calfSex ?? "female",
      calf_ids: "[]",
      calving_date: d.calvingDate,
      calving_ease: d.calvingEase ?? "normal",
      notes: d.notes ?? "",
      created_at: d.createdAt ?? getNairobiToday(),
    }),
  },
};

/* Accounts */
const email = z.string().trim().toLowerCase().email("Enter a valid email address.").max(150);
export const newPassword = z
  .string()
  .min(6, "Password must be at least 6 characters.")
  .max(128, "Password must be at most 128 characters.");
const personName = z.string().trim().min(2, "Name must be at least 2 characters.").max(100);
const role = z.enum(["farmer", "admin"]);

export const loginSchema = z.object({
  email,
  password: z.string().min(1, "Password is required.").max(128),
});

export const registerSchema = z.object({
  name: personName,
  email,
  password: newPassword,
  farmName: z.string().trim().min(2).max(150).optional(),
  location: z.string().trim().max(200).optional(),
  phone: z.string().trim().max(30).optional(),
});

export const adminCreateUserSchema = z.object({
  name: personName,
  email,
  password: newPassword,
  role: role.default("farmer"),
});

export const adminUpdateUserSchema = z.object({ name: personName, email, role });
export const idParamSchema = z.string().min(1).max(100).regex(/^[A-Za-z0-9_-]+$/);

/* Analytics */
export const summaryQuerySchema = z.object({
  days: z.coerce.number().int().min(1, "days must be between 1 and 366.").max(366, "days must be between 1 and 366.").default(30),
  to: isoDate.optional(),
  from: isoDate.optional(),
});

/* AI */
export const adviceRequestSchema = z.object({
  periodDays: z.number().int().min(1).max(365).optional(),
  to: isoDate.optional(),
  from: isoDate.optional(),
});

export const chatRequestSchema = z.object({
  question: text(1000),
  periodDays: z.number().int().min(1).max(365).optional(),
  to: isoDate.optional(),
  from: isoDate.optional(),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(3000) }))
    .max(10)
    .optional(),
});

export function validationDetails(error: z.ZodError) {
  return error.issues.map((issue) => ({
    field: issue.path.join(".") || null,
    message: issue.message,
  }));
}
