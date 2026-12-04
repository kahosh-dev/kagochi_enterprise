import Database from "better-sqlite3";
import crypto from "node:crypto";
import { config } from "./config.js";
import {
  resourceTables,
  type CalvingInput,
  type HarvestInput,
  type ResourceName,
  type RecordValues,
  type RecordRow,
  type UserRow,
  type LivestockCalvingConfirmation,
} from "./store.js";
import { DEFAULT_VACCINES } from "./vaccineDefaults.js";
import { DEFAULT_FEED_TYPES } from "./feedTypeDefaults.js";
import { getCalendarMonthsBetween, getNairobiToday } from "./age.js";
import { hasNonNegativePopulation, livestockInitialCount, livestockStatusFromEvents, populationAtDate, type PopulationEventLike } from "./population.js";
import { calvingCalfIds, harvestEventType, ReproductionError, validateCalving, validateHarvest } from "./reproduction.js";

let _db: Database.Database | null = null;

function initSqlite(database: Database.Database): void {
  database.pragma("journal_mode = WAL");
  database.pragma("foreign_keys = ON");

  /*
   * Schema. Table and column names are backward-compatible so
   * existing kagochi.db files keep working; new columns and tables are added
   * non-destructively by the migration step below.
   */
  database.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS farms (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      farm_name TEXT NOT NULL,
      location TEXT,
      phone TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS poultry_batches (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      breed TEXT NOT NULL,
      purpose TEXT NOT NULL,
      initial_count INTEGER NOT NULL,
      current_count INTEGER NOT NULL,
      age_weeks INTEGER NOT NULL,
      date_added TEXT NOT NULL,
      stage TEXT NOT NULL DEFAULT 'adult',
      source TEXT NOT NULL DEFAULT '',
      purchase_price REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      hatch_date TEXT NOT NULL DEFAULT '',
      is_hatch_date_estimated INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS livestock (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      breed TEXT NOT NULL,
      age_years REAL NOT NULL,
      date_added TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'cow',
      tag_number TEXT NOT NULL DEFAULT '',
      sex TEXT NOT NULL DEFAULT 'female',
      dam_id TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      notes TEXT NOT NULL DEFAULT '',
      date_of_birth TEXT NOT NULL DEFAULT '',
      is_birth_date_estimated INTEGER NOT NULL DEFAULT 0,
      prior_calvings INTEGER NOT NULL DEFAULT 0,
      first_calved_on TEXT,
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS production (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      type TEXT NOT NULL,
      quantity REAL NOT NULL,
      unit TEXT NOT NULL,
      date TEXT NOT NULL,
      destination TEXT NOT NULL DEFAULT 'produced',
      selling_price REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      animal_type TEXT NOT NULL DEFAULT '',
      group_name TEXT NOT NULL DEFAULT '',
      target_id TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS meat_production (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      target_id TEXT NOT NULL,
      target_name TEXT NOT NULL,
      species TEXT NOT NULL DEFAULT 'poultry',
      date TEXT NOT NULL,
      count_harvested INTEGER NOT NULL DEFAULT 0,
      total_weight_kg REAL NOT NULL DEFAULT 0,
      average_weight_kg REAL NOT NULL DEFAULT 0,
      selling_price_per_kg REAL NOT NULL DEFAULT 0,
      total_revenue REAL NOT NULL DEFAULT 0,
      destination TEXT NOT NULL DEFAULT 'sold',
      notes TEXT NOT NULL DEFAULT '',
      event_id TEXT NOT NULL DEFAULT '',
      idempotency_key TEXT NOT NULL DEFAULT '',
      income_id TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS weight_records (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      date TEXT NOT NULL,
      weight_kg REAL NOT NULL,
      sample_size INTEGER NOT NULL DEFAULT 1,
      notes TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS calving_events (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      dam_id TEXT NOT NULL,
      dam_name TEXT NOT NULL,
      calf_id TEXT NOT NULL DEFAULT '',
      calf_name TEXT NOT NULL DEFAULT '',
      calf_sex TEXT NOT NULL DEFAULT 'female',
      calf_ids TEXT NOT NULL DEFAULT '[]',
      calving_date TEXT NOT NULL,
      calving_ease TEXT NOT NULL DEFAULT 'normal',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS feeding (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      animal_type TEXT NOT NULL,
      feed_type TEXT NOT NULL,
      quantity REAL NOT NULL,
      unit TEXT NOT NULL,
      date TEXT NOT NULL,
      cost REAL NOT NULL DEFAULT 0,
      kg_per_unit_override REAL,
      supplier TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      group_name TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      amount REAL NOT NULL,
      date TEXT NOT NULL,
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS income (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      amount REAL NOT NULL,
      date TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS vaccinations (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      species TEXT NOT NULL,
      target_type TEXT NOT NULL DEFAULT '',
      target_id TEXT NOT NULL DEFAULT '',
      target_name TEXT NOT NULL,
      vaccine_name TEXT NOT NULL,
      disease TEXT NOT NULL DEFAULT '',
      date_administered TEXT NOT NULL DEFAULT '',
      date_due TEXT NOT NULL,
      dose TEXT NOT NULL DEFAULT '',
      administered_by TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'upcoming',
      count_vaccinated INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS vaccination_schedules (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      species TEXT NOT NULL,
      category TEXT NOT NULL,
      vaccine_name TEXT NOT NULL,
      target_disease TEXT NOT NULL,
      age_days_due INTEGER NOT NULL,
      booster_interval_days INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS population_events (
      id          TEXT PRIMARY KEY,
      owner_id    TEXT NOT NULL,
      species     TEXT NOT NULL CHECK(species IN ('poultry','cattle')),
      target_id   TEXT NOT NULL,
      target_name TEXT NOT NULL,
      event_type  TEXT NOT NULL CHECK(event_type IN ('addition','death','sale','transfer_in','transfer_out')),
      count       INTEGER NOT NULL CHECK(count > 0),
      date        TEXT NOT NULL,
      reason      TEXT NOT NULL DEFAULT '',
      notes       TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS event_audit_log (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('create', 'update', 'delete', 'undo')),
      changed_by TEXT NOT NULL,
      changed_at TEXT NOT NULL,
      before_state TEXT NOT NULL DEFAULT '{}',
      after_state TEXT NOT NULL DEFAULT '{}',
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS vaccines (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      species TEXT NOT NULL,
      name TEXT NOT NULL,
      disease TEXT NOT NULL,
      default_method TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS feed_types (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      animal_type TEXT NOT NULL,
      category TEXT NOT NULL,
      name TEXT NOT NULL,
      default_unit TEXT NOT NULL DEFAULT 'kg',
      kg_per_unit REAL,
      is_active INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  /*
   * Non-destructive migrations: only add what is missing.
   */
  function hasColumn(table: string, column: string): boolean {
    try {
      const columns = database.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
      return columns.some((c) => c.name === column);
    } catch {
      return false;
    }
  }

  function ensureColumn(table: string, column: string, def: string) {
    if (!hasColumn(table, column)) {
      try {
        database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
      } catch {
        // ignore if already exists
      }
    }
  }

  // User migrations
  ensureColumn("users", "role", "TEXT NOT NULL DEFAULT 'farmer'");
  ensureColumn("users", "token_version", "INTEGER NOT NULL DEFAULT 0");

  // Poultry migrations
  ensureColumn("poultry_batches", "stage", "TEXT NOT NULL DEFAULT 'adult'");
  ensureColumn("poultry_batches", "source", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("poultry_batches", "purchase_price", "REAL NOT NULL DEFAULT 0");
  ensureColumn("poultry_batches", "notes", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("poultry_batches", "hatch_date", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("poultry_batches", "is_hatch_date_estimated", "INTEGER NOT NULL DEFAULT 0");

  // Livestock migrations
  ensureColumn("livestock", "category", "TEXT NOT NULL DEFAULT 'cow'");
  ensureColumn("livestock", "tag_number", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("livestock", "sex", "TEXT NOT NULL DEFAULT 'female'");
  ensureColumn("livestock", "dam_id", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("livestock", "status", "TEXT NOT NULL DEFAULT 'active'");
  ensureColumn("livestock", "notes", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("livestock", "date_of_birth", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("livestock", "is_birth_date_estimated", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn("livestock", "prior_calvings", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn("livestock", "first_calved_on", "TEXT");

  // Backfill estimated hatch_date for existing poultry rows without hatch_date
  try {
    const unmigratedPoultry = database.prepare(
      "SELECT id, age_weeks, date_added FROM poultry_batches WHERE hatch_date IS NULL OR hatch_date = ''"
    ).all() as { id: string; age_weeks: number; date_added: string }[];
    const updatePoultryHatch = database.prepare(
      "UPDATE poultry_batches SET hatch_date = ?, is_hatch_date_estimated = 1 WHERE id = ?"
    );
    for (const p of unmigratedPoultry) {
      const baseDate = (p.date_added && p.date_added.slice(0, 10)) || new Date().toISOString().slice(0, 10);
      const daysAgo = (p.age_weeks || 0) * 7;
      const d = new Date(Date.parse(`${baseDate}T00:00:00Z`) - daysAgo * 86_400_000);
      const estimatedDate = !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : baseDate;
      updatePoultryHatch.run(estimatedDate, p.id);
    }
  } catch {
    // ignore if columns not accessible
  }

  // Backfill estimated date_of_birth for existing livestock rows without date_of_birth
  try {
    const unmigratedLivestock = database.prepare(
      "SELECT id, age_years, date_added FROM livestock WHERE date_of_birth IS NULL OR date_of_birth = ''"
    ).all() as { id: string; age_years: number; date_added: string }[];
    const updateLivestockDob = database.prepare(
      "UPDATE livestock SET date_of_birth = ?, is_birth_date_estimated = 1 WHERE id = ?"
    );
    for (const l of unmigratedLivestock) {
      const baseDate = (l.date_added && l.date_added.slice(0, 10)) || new Date().toISOString().slice(0, 10);
      const daysAgo = Math.round((l.age_years || 0) * 365.25);
      const d = new Date(Date.parse(`${baseDate}T00:00:00Z`) - daysAgo * 86_400_000);
      const estimatedDate = !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : baseDate;
      updateLivestockDob.run(estimatedDate, l.id);
    }
  } catch {
    // ignore if columns not accessible
  }

  // Production migrations
  ensureColumn("production", "destination", "TEXT NOT NULL DEFAULT 'produced'");
  ensureColumn("production", "selling_price", "REAL NOT NULL DEFAULT 0");
  ensureColumn("production", "notes", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("production", "animal_type", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("production", "group_name", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("production", "target_id", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("meat_production", "event_id", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("meat_production", "idempotency_key", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("meat_production", "income_id", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("calving_events", "calf_id", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("calving_events", "calf_ids", "TEXT NOT NULL DEFAULT '[]'");

  // Feeding migrations
  ensureColumn("feeding", "cost", "REAL NOT NULL DEFAULT 0");
  ensureColumn("feeding", "supplier", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("feeding", "notes", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("feeding", "group_name", "TEXT NOT NULL DEFAULT ''");

  // Livestock stage eligibility migration
  ensureColumn("livestock", "has_calved", "INTEGER NOT NULL DEFAULT 0");

  // Vaccinations migrations (ensure both old and new schemas are handled)
  ensureColumn("vaccinations", "target_type", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("vaccinations", "disease", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("vaccinations", "dose", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("vaccinations", "administered_by", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("vaccinations", "count_vaccinated", "INTEGER NOT NULL DEFAULT 0");

  // Vaccines reference table migrations
  ensureColumn("vaccines", "notes", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("vaccines", "is_active", "INTEGER NOT NULL DEFAULT 1");

  // Feed types reference table migrations
  ensureColumn("feed_types", "default_unit", "TEXT NOT NULL DEFAULT 'kg'");
  ensureColumn("feed_types", "kg_per_unit", "REAL");
  ensureColumn("feed_types", "is_active", "INTEGER NOT NULL DEFAULT 1");
  ensureColumn("feeding", "kg_per_unit_override", "REAL");

  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_poultry_owner ON poultry_batches(owner_id, date_added);
    CREATE INDEX IF NOT EXISTS idx_livestock_owner ON livestock(owner_id, date_added);
    CREATE INDEX IF NOT EXISTS idx_production_owner ON production(owner_id, date);
    CREATE INDEX IF NOT EXISTS idx_meat_production_owner_date ON meat_production(owner_id, date);
    CREATE INDEX IF NOT EXISTS idx_meat_production_target ON meat_production(owner_id, target_id);
    CREATE INDEX IF NOT EXISTS idx_weight_records_owner_target_date ON weight_records(owner_id, target_type, target_id, date);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_meat_production_event ON meat_production(event_id) WHERE event_id <> '';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_meat_production_idempotency ON meat_production(owner_id, idempotency_key) WHERE idempotency_key <> '';
    CREATE INDEX IF NOT EXISTS idx_calving_events_owner_date ON calving_events(owner_id, calving_date);
    CREATE INDEX IF NOT EXISTS idx_calving_events_dam ON calving_events(owner_id, dam_id);
    CREATE INDEX IF NOT EXISTS idx_calving_events_calf ON calving_events(owner_id, calf_id);
    CREATE INDEX IF NOT EXISTS idx_feeding_owner ON feeding(owner_id, date);
    CREATE INDEX IF NOT EXISTS idx_expenses_owner ON expenses(owner_id, date);
    CREATE INDEX IF NOT EXISTS idx_income_owner ON income(owner_id, date);
    CREATE INDEX IF NOT EXISTS idx_vaccinations_owner ON vaccinations(owner_id, date_due);
    CREATE INDEX IF NOT EXISTS idx_vac_schedules_owner ON vaccination_schedules(owner_id, species, category);
    CREATE INDEX IF NOT EXISTS idx_vaccines_owner ON vaccines(owner_id, species, is_active);
    CREATE INDEX IF NOT EXISTS idx_feed_types_owner ON feed_types(owner_id, animal_type, is_active);
    CREATE INDEX IF NOT EXISTS idx_pop_events_owner ON population_events(owner_id, date);
    CREATE INDEX IF NOT EXISTS idx_pop_events_target ON population_events(owner_id, target_id);
  `);

  // Seed default vaccines & feed types for existing users if they have none
  try {
    const existingUsers = database.prepare("SELECT id FROM users").all() as { id: string }[];
    for (const u of existingUsers) {
      seedDefaultVaccinesForOwnerDb(database, u.id);
      seedDefaultFeedTypesForOwnerDb(database, u.id);
    }
  } catch {
    // ignore
  }
}

export function seedDefaultFeedTypesForOwnerDb(dbInstance: Database.Database, ownerId: string) {
  try {
    const existing = dbInstance.prepare("SELECT COUNT(*) as c FROM feed_types WHERE owner_id = ?").get(ownerId) as { c: number } | undefined;
    if (!existing || existing.c === 0) {
      const insert = dbInstance.prepare(
        "INSERT INTO feed_types (id, owner_id, animal_type, category, name, default_unit, kg_per_unit, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, 1)"
      );
      for (const ft of DEFAULT_FEED_TYPES) {
        insert.run(crypto.randomUUID(), ownerId, ft.animal_type, ft.category, ft.name, ft.default_unit, ft.kg_per_unit ?? null);
      }
    }
    const update = dbInstance.prepare(
      "UPDATE feed_types SET kg_per_unit = ? WHERE owner_id = ? AND animal_type = ? AND name = ? AND kg_per_unit IS NULL"
    );
    for (const ft of DEFAULT_FEED_TYPES) if (ft.kg_per_unit) update.run(ft.kg_per_unit, ownerId, ft.animal_type, ft.name);
  } catch {
    // ignore
  }
}

export function seedDefaultFeedTypesForOwner(ownerId: string) {
  seedDefaultFeedTypesForOwnerDb(db, ownerId);
}

export function seedDefaultVaccinesForOwnerDb(dbInstance: Database.Database, ownerId: string) {
  try {
    const existing = dbInstance.prepare("SELECT COUNT(*) as c FROM vaccines WHERE owner_id = ?").get(ownerId) as { c: number } | undefined;
    if (!existing || existing.c === 0) {
      const insert = dbInstance.prepare(
        "INSERT INTO vaccines (id, owner_id, species, name, disease, default_method, notes, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, 1)"
      );
      for (const v of DEFAULT_VACCINES) {
        insert.run(crypto.randomUUID(), ownerId, v.species, v.name, v.disease, v.default_method, v.notes);
      }
    }
  } catch {
    // ignore
  }
}

export function seedDefaultVaccinesForOwner(ownerId: string) {
  seedDefaultVaccinesForOwnerDb(db, ownerId);
}

/**
 * Lazily opens and initializes the SQLite database on first access.
 * If the application is running with PostgreSQL in production,
 * getDb() is never called and no local SQLite file is created.
 */
export function getDb(): Database.Database {
  if (!_db) {
    _db = new Database(config.databasePath);
    initSqlite(_db);
  }
  return _db;
}

export const db: Database.Database = new Proxy({} as Database.Database, {
  get(_target, prop) {
    const instance = getDb();
    const val = (instance as unknown as Record<string | symbol, unknown>)[prop];
    return typeof val === "function" ? val.bind(instance) : val;
  },
});

/* ------------------------------------------------------------------ */
/* Users                                                              */
/* ------------------------------------------------------------------ */
const userColumns = "id, name, email, password_hash, role, token_version, created_at";

export function findUserByEmail(email: string): UserRow | undefined {
  return db
    .prepare(`SELECT ${userColumns} FROM users WHERE LOWER(email) = LOWER(?)`)
    .get(email.toLowerCase().trim()) as UserRow | undefined;
}

export function findUserById(id: string): UserRow | undefined {
  return db.prepare(`SELECT ${userColumns} FROM users WHERE id = ?`).get(id) as UserRow | undefined;
}

export function createUser(id: string, name: string, email: string, passwordHash: string, role: "farmer" | "admin" = "farmer") {
  return db
    .prepare(
      `INSERT INTO users (id, name, email, password_hash, role, token_version, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`
    )
    .run(id, name.trim(), email.toLowerCase().trim(), passwordHash, role, new Date().toISOString());
}

export function incrementTokenVersion(id: string) {
  return db.prepare("UPDATE users SET token_version = token_version + 1 WHERE id = ?").run(id);
}

export function setUserPassword(id: string, passwordHash: string) {
  return db
    .prepare("UPDATE users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?")
    .run(passwordHash, id);
}

export function setUserRole(id: string, role: "farmer" | "admin") {
  return db.prepare("UPDATE users SET role = ? WHERE id = ?").run(role, id);
}

export function countAdmins(): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get() as { n: number };
  return row.n;
}

export function getAllUsers() {
  return db
    .prepare("SELECT id, name, email, role, created_at FROM users ORDER BY created_at DESC")
    .all() as { id: string; name: string; email: string; role: string; created_at: string }[];
}

export function adminUpdateUser(id: string, name: string, email: string, role: "farmer" | "admin") {
  return db
    .prepare("UPDATE users SET name = ?, email = ?, role = ? WHERE id = ?")
    .run(name.trim(), email.toLowerCase().trim(), role, id);
}

export function adminDeleteUser(id: string) {
  return db.prepare("DELETE FROM users WHERE id = ?").run(id);
}

/* ------------------------------------------------------------------ */
/* Farm profile                                                       */
/* ------------------------------------------------------------------ */
export function createFarm(id: string, ownerId: string, farmName: string, location: string, phone: string) {
  return db
    .prepare(
      `INSERT INTO farms (id, owner_id, farm_name, location, phone, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(id, ownerId, farmName.trim(), location.trim(), phone.trim(), new Date().toISOString());
}

export function findFarmByOwnerId(ownerId: string) {
  return db
    .prepare("SELECT id, farm_name, location, phone, created_at FROM farms WHERE owner_id = ? LIMIT 1")
    .get(ownerId) as
    | { id: string; farm_name: string; location: string; phone: string; created_at: string }
    | undefined;
}

/* ------------------------------------------------------------------ */
/* Farm records                                                       */
/* ------------------------------------------------------------------ */
export { resourceTables, type ResourceName, type RecordValues, type RecordRow, type UserRow };

export function listRecords(resource: ResourceName, ownerId: string): RecordRow[] {
  if (resource === "vaccines") {
    seedDefaultVaccinesForOwner(ownerId);
  }
  if (resource === "feed_types") {
    seedDefaultFeedTypesForOwner(ownerId);
  }
  const { table, columns, dateColumn } = resourceTables[resource];
  return db
    .prepare(`SELECT id, ${columns.join(", ")} FROM ${table} WHERE owner_id = ? ORDER BY ${dateColumn} DESC, rowid DESC`)
    .all(ownerId) as RecordRow[];
}

export function listRecordsForPeriod(
  resource: ResourceName,
  ownerId: string,
  from: string | undefined,
  to: string,
): RecordRow[] {
  const { table, columns, dateColumn } = resourceTables[resource];
  const predicates = ["owner_id = ?", `${dateColumn} <= ?`];
  const params: (string | number)[] = [ownerId, to];
  if (from) {
    predicates.push(`${dateColumn} >= ?`);
    params.push(from);
  }
  return db
    .prepare(`SELECT id, ${columns.join(", ")} FROM ${table} WHERE ${predicates.join(" AND ")} ORDER BY ${dateColumn} DESC, rowid DESC`)
    .all(...params) as RecordRow[];
}

function orderedValues(resource: ResourceName, values: RecordValues) {
  return resourceTables[resource].columns.map((column) => {
    const value = values[column];
    if ((column === "kg_per_unit" || column === "kg_per_unit_override") && (value === undefined || value === null)) return null;
    if (value !== undefined && value !== null) return value;
    if (column === "stage") return "adult";
    if (column === "category") return "cow";
    if (column === "sex") return "female";
    if (column === "status") return resource === "livestock" ? "active" : "upcoming";
    if (column === "destination") return "produced";
    if (column === "default_unit") return "kg";
    if (column === "calf_ids") return "[]";
    if (column === "event_id" || column === "idempotency_key") return "";
    if (column === "is_active") return 1;
    if (
      column === "purchase_price" ||
      column === "selling_price" ||
      column === "cost" ||
      column === "booster_interval_days" ||
      column === "age_days_due" ||
      column === "quantity" ||
      column === "count_vaccinated" ||
      column === "is_hatch_date_estimated" ||
      column === "is_birth_date_estimated"
    ) {
      return 0;
    }
    return "";
  });
}

export function createRecord(resource: ResourceName, id: string, ownerId: string, values: RecordValues) {
  const { table, columns } = resourceTables[resource];
  const placeholders = columns.map(() => "?").join(", ");
  return db
    .prepare(`INSERT INTO ${table} (id, owner_id, ${columns.join(", ")}) VALUES (?, ?, ${placeholders})`)
    .run(id, ownerId, ...orderedValues(resource, values));
}

export function updateRecord(resource: ResourceName, id: string, ownerId: string, values: RecordValues) {
  const { table, columns } = resourceTables[resource];
  const assignments = columns.map((column) => `${column} = ?`).join(", ");
  return db
    .prepare(`UPDATE ${table} SET ${assignments} WHERE id = ? AND owner_id = ?`)
    .run(...orderedValues(resource, values), id, ownerId);
}

export function deleteRecord(resource: ResourceName, id: string, ownerId: string) {
  const { table } = resourceTables[resource];
  return db.prepare(`DELETE FROM ${table} WHERE id = ? AND owner_id = ?`).run(id, ownerId);
}

/* ------------------------------------------------------------------ */
/* Population Events                                                   */
/* ------------------------------------------------------------------ */
export interface PopulationEventRow {
  id: string;
  owner_id: string;
  species: 'poultry' | 'cattle';
  target_id: string;
  target_name: string;
  event_type: 'addition' | 'death' | 'sale' | 'transfer_in' | 'transfer_out';
  count: number;
  date: string;
  reason: string;
  notes: string;
}

/** Returns all events for this owner, optionally filtered by species and/or targetId. */
export function listPopulationEvents(
  ownerId: string,
  species?: string,
  targetId?: string,
  from?: string,
  to?: string,
): PopulationEventRow[] {
  let sql = `SELECT id, owner_id, species, target_id, target_name, event_type, count, date, reason, notes
             FROM population_events WHERE owner_id = ?`;
  const params: unknown[] = [ownerId];
  if (species) { sql += ` AND species = ?`; params.push(species); }
  if (targetId) { sql += ` AND target_id = ?`; params.push(targetId); }
  if (from) { sql += ` AND date >= ?`; params.push(from); }
  if (to) { sql += ` AND date <= ?`; params.push(to); }
  sql += ` ORDER BY date DESC, rowid DESC`;
  return db.prepare(sql).all(...params) as PopulationEventRow[];
}

/** Returns the net survivor count contributed by events alone (not counting initial_count). */
export function getSurvivorCount(ownerId: string, targetId: string): number {
  const row = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN event_type IN ('addition','transfer_in') THEN count ELSE 0 END), 0)
      - COALESCE(SUM(CASE WHEN event_type IN ('death','sale','transfer_out') THEN count ELSE 0 END), 0)
      AS net
    FROM population_events
    WHERE owner_id = ? AND target_id = ?
  `).get(ownerId, targetId) as { net: number };
  return row.net;
}

function batchCurrentCount(targetId: string, ownerId: string): number {
  const row = db.prepare(`SELECT current_count FROM poultry_batches WHERE id = ? AND owner_id = ?`).get(targetId, ownerId) as { current_count: number } | undefined;
  return Number(row?.current_count ?? 0);
}

/** Inserts a new population event. Throws Error('NEGATIVE_POPULATION') if the event
 *  would make survivors go below zero. */
export function createPopulationEvent(
  id: string,
  ownerId: string,
  data: Omit<PopulationEventRow, 'id' | 'owner_id'>,
  options: { allowSnapshotReconciliation?: boolean } = {},
): void {
  const run = db.transaction(() => {
    let initialCount: number;
    let dateAdded: string;
    let damId = "";
    let birthDate = "";
    if (data.species === 'poultry') {
      const batch = db.prepare(
        `SELECT initial_count, current_count, date_added FROM poultry_batches WHERE id = ? AND owner_id = ?`
      ).get(data.target_id, ownerId) as { initial_count: number; current_count: number; date_added: string } | undefined;
      if (!batch) throw new Error('POPULATION_TARGET_NOT_FOUND');
      initialCount = Number(batch.initial_count);
      dateAdded = batch.date_added;
    } else {
      const animal = db.prepare(
        `SELECT id, date_added, dam_id, date_of_birth FROM livestock WHERE id = ? AND owner_id = ?`
      ).get(data.target_id, ownerId) as { id: string; date_added: string; dam_id: string; date_of_birth: string } | undefined;
      if (!animal) throw new Error('POPULATION_TARGET_NOT_FOUND');
      if (data.count !== 1) throw new Error('CATTLE_EVENT_COUNT_MUST_BE_ONE');
      if (data.event_type === 'addition') throw new Error('CATTLE_ADDITION_REQUIRES_ANIMAL_RECORD');
      initialCount = 1;
      dateAdded = animal.date_added;
      damId = animal.dam_id;
      birthDate = animal.date_of_birth;
    }
    if (data.date < String(dateAdded).slice(0, 10)) throw new Error('POPULATION_EVENT_BEFORE_TARGET');

    const existing = db.prepare(
      `SELECT id, event_type, count, date FROM population_events WHERE owner_id = ? AND species = ? AND target_id = ?`
    ).all(ownerId, data.species, data.target_id) as PopulationEventLike[];
    if (data.species === "cattle") initialCount = livestockInitialCount(damId, birthDate, existing);
    if (!options.allowSnapshotReconciliation) {
      if (data.species === 'poultry' && batchCurrentCount(data.target_id, ownerId) !== populationAtDate(initialCount, existing, getNairobiToday())) {
        throw new Error('POPULATION_SNAPSHOT_REQUIRES_BACKFILL');
      }
      if (data.species === 'cattle') {
        const storedStatus = String((db.prepare(`SELECT status FROM livestock WHERE id = ? AND owner_id = ?`).get(data.target_id, ownerId) as { status: string } | undefined)?.status ?? 'active');
        if (storedStatus !== livestockStatusFromEvents(existing, getNairobiToday(), initialCount)) throw new Error('POPULATION_SNAPSHOT_REQUIRES_BACKFILL');
      }
    }
    const proposed = [...existing, { id, event_type: data.event_type, count: data.count, date: data.date }];
    if (!hasNonNegativePopulation(initialCount, proposed)) throw new Error('NEGATIVE_POPULATION');

    db.prepare(`
      INSERT INTO population_events (id, owner_id, species, target_id, target_name, event_type, count, date, reason, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, ownerId, data.species, data.target_id, data.target_name, data.event_type, data.count, data.date, data.reason, data.notes);
    db.prepare(`INSERT INTO event_audit_log (id, owner_id, event_id, action, changed_by, changed_at, before_state, after_state) VALUES (?, ?, ?, 'create', ?, ?, ?, ?)`)
      .run(crypto.randomUUID(), ownerId, id, ownerId, new Date().toISOString(), JSON.stringify({}), JSON.stringify(data));

    const liveCount = Math.max(0, populationAtDate(initialCount, proposed, getNairobiToday()));
    if (data.species === 'poultry') {
      db.prepare(`UPDATE poultry_batches SET current_count = ? WHERE id = ? AND owner_id = ?`).run(liveCount, data.target_id, ownerId);
    } else {
      const status = livestockStatusFromEvents(proposed, getNairobiToday(), initialCount);
      db.prepare(`UPDATE livestock SET status = ? WHERE id = ? AND owner_id = ?`).run(status, data.target_id, ownerId);
    }
  });
  run.immediate();
}

export function deletePopulationEvent(id: string, ownerId: string, action: "delete" | "undo" = "delete"): { changes: number } {
  const run = db.transaction(() => {
    const event = db.prepare(
      `SELECT species, target_id, target_name, event_type, count, date, reason, notes FROM population_events WHERE id = ? AND owner_id = ?`
    ).get(id, ownerId) as { species: 'poultry' | 'cattle'; target_id: string; target_name: string; event_type: string; count: number; date: string; reason: string; notes: string } | undefined;
    if (!event) return { changes: 0 };
    const allEvents = db.prepare(`SELECT id, event_type, count, date FROM population_events WHERE owner_id = ? AND species = ? AND target_id = ?`).all(ownerId, event.species, event.target_id) as PopulationEventLike[];
    const remaining = allEvents.filter((item) => item.id !== id);
    let initialCount = event.species === 'poultry'
      ? Number((db.prepare(`SELECT initial_count FROM poultry_batches WHERE id = ? AND owner_id = ?`).get(event.target_id, ownerId) as { initial_count: number } | undefined)?.initial_count ?? 0)
      : 1;
    let damId = "";
    let birthDate = "";
    if (event.species === "cattle") {
      const animal = db.prepare("SELECT dam_id, date_of_birth FROM livestock WHERE id = ? AND owner_id = ?")
        .get(event.target_id, ownerId) as { dam_id: string; date_of_birth: string } | undefined;
      damId = animal?.dam_id ?? "";
      birthDate = animal?.date_of_birth ?? "";
      initialCount = livestockInitialCount(damId, birthDate, allEvents);
    }
    if (!hasNonNegativePopulation(initialCount, remaining)) throw new Error('NEGATIVE_POPULATION');
    if (event.species === 'poultry') {
      const cached = batchCurrentCount(event.target_id, ownerId);
      if (cached !== populationAtDate(initialCount, allEvents, getNairobiToday())) throw new Error('POPULATION_SNAPSHOT_REQUIRES_BACKFILL');
    } else {
      const status = String((db.prepare(`SELECT status FROM livestock WHERE id = ? AND owner_id = ?`).get(event.target_id, ownerId) as { status: string } | undefined)?.status ?? 'active');
      if (status !== livestockStatusFromEvents(allEvents, getNairobiToday(), initialCount)) throw new Error('POPULATION_SNAPSHOT_REQUIRES_BACKFILL');
    }
    const deleted = db.prepare(`DELETE FROM population_events WHERE id = ? AND owner_id = ?`).run(id, ownerId);
    db.prepare(`INSERT INTO event_audit_log (id, owner_id, event_id, action, changed_by, changed_at, before_state, after_state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(crypto.randomUUID(), ownerId, id, action, ownerId, new Date().toISOString(), JSON.stringify(event), JSON.stringify({}));
    if (event.species === 'poultry') {
      const batch = db.prepare(`SELECT initial_count FROM poultry_batches WHERE id = ? AND owner_id = ?`).get(event.target_id, ownerId) as { initial_count: number } | undefined;
      if (batch) {
        const events = db.prepare(`SELECT id, event_type, count, date FROM population_events WHERE owner_id = ? AND species = 'poultry' AND target_id = ?`).all(ownerId, event.target_id) as PopulationEventLike[];
        db.prepare(`UPDATE poultry_batches SET current_count = ? WHERE id = ? AND owner_id = ?`).run(Math.max(0, populationAtDate(Number(batch.initial_count), events, getNairobiToday())), event.target_id, ownerId);
      }
    } else {
      const events = db.prepare(`SELECT id, event_type, count, date FROM population_events WHERE owner_id = ? AND species = 'cattle' AND target_id = ?`).all(ownerId, event.target_id) as PopulationEventLike[];
      const animal = db.prepare("SELECT dam_id, date_of_birth FROM livestock WHERE id = ? AND owner_id = ?")
        .get(event.target_id, ownerId) as { dam_id: string; date_of_birth: string } | undefined;
      const initialCount = livestockInitialCount(animal?.dam_id, animal?.date_of_birth, events);
      const status = livestockStatusFromEvents(events, getNairobiToday(), initialCount);
      db.prepare(`UPDATE livestock SET status = ? WHERE id = ? AND owner_id = ?`).run(status, event.target_id, ownerId);
    }
    return { changes: Number(deleted.changes) };
  });
  return run.immediate();
}

function populationEventsFor(ownerId: string, species: "poultry" | "cattle", targetId: string): PopulationEventLike[] {
  return db.prepare(
    `SELECT id, event_type, count, date FROM population_events
     WHERE owner_id = ? AND species = ? AND target_id = ? ORDER BY date, id`
  ).all(ownerId, species, targetId) as PopulationEventLike[];
}

function insertReproductionPopulationEvent(input: {
  id: string;
  ownerId: string;
  species: "poultry" | "cattle";
  targetId: string;
  targetName: string;
  eventType: "addition" | "death" | "sale";
  date: string;
  notes: string;
}): void {
  db.prepare(
    `INSERT INTO population_events (id, owner_id, species, target_id, target_name, event_type, count, date, reason, notes)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
  ).run(input.id, input.ownerId, input.species, input.targetId, input.targetName, input.eventType, input.date, "reproduction_or_harvest", input.notes);
  db.prepare(
    `INSERT INTO event_audit_log (id, owner_id, event_id, action, changed_by, changed_at, before_state, after_state)
     VALUES (?, ?, ?, 'create', ?, ?, '{}', ?)`
  ).run(crypto.randomUUID(), input.ownerId, input.id, input.ownerId, new Date().toISOString(), JSON.stringify(input));
}

function setPopulationSnapshot(
  ownerId: string,
  species: "poultry" | "cattle",
  targetId: string,
  initialCount: number,
  events: readonly PopulationEventLike[],
  damId = "",
  birthDate?: string,
): void {
  const liveCount = Math.max(0, populationAtDate(initialCount, events, getNairobiToday()));
  if (species === "poultry") {
    db.prepare("UPDATE poultry_batches SET current_count = ? WHERE id = ? AND owner_id = ?").run(liveCount, targetId, ownerId);
  } else {
    const baseCount = livestockInitialCount(damId, birthDate, events);
    db.prepare("UPDATE livestock SET status = ? WHERE id = ? AND owner_id = ?")
      .run(livestockStatusFromEvents(events, getNairobiToday(), baseCount), targetId, ownerId);
  }
}

export function recordCalving(id: string, ownerId: string, data: CalvingInput): { changes: number } {
  const run = db.transaction(() => {
    const dam = db.prepare(
      `SELECT id, name, sex, status, category, date_of_birth, dam_id FROM livestock
       WHERE id = ? AND owner_id = ?`
    ).get(data.dam_id, ownerId) as {
      id: string; name: string; sex: string; status: string; category: string; date_of_birth: string; dam_id: string;
    } | undefined;
    if (!dam) throw new ReproductionError("DAM_NOT_FOUND");
    const damEvents = populationEventsFor(ownerId, "cattle", data.dam_id);
    const priorCalvings = db.prepare(
      "SELECT calving_date FROM calving_events WHERE owner_id = ? AND dam_id = ?"
    ).all(ownerId, data.dam_id) as { calving_date: string }[];
    const rule = validateCalving(
      dam,
      data.calving_date,
      priorCalvings.map((event) => event.calving_date),
      damEvents,
    );
    if (rule) throw new ReproductionError(rule);
    if (data.calves.length < 1 || data.calves.length > 3) throw new ReproductionError("INVALID_RECORD");

    const calves = data.calves.map((calf, index) => {
      const calfId = crypto.randomUUID();
      const tag = calf.tag.trim() || `CALF-${calfId.slice(0, 8).toUpperCase()}`;
      const name = calf.name.trim() || `${dam.name} calf ${index + 1}`;
      return { id: calfId, tag, name, sex: calf.sex, outcome: calf.outcome };
    });
    const first = calves[0];
    db.prepare(
      `INSERT INTO calving_events
       (id, owner_id, dam_id, dam_name, calf_id, calf_name, calf_sex, calf_ids, calving_date, calving_ease, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id, ownerId, data.dam_id, dam.name, first.id, first.name,
      first.sex, JSON.stringify(calves.map((calf) => calf.id)), data.calving_date,
      data.calving_ease, data.notes, data.created_at,
    );
    db.prepare("UPDATE livestock SET has_calved = 1, category = 'cow' WHERE id = ? AND owner_id = ?")
      .run(data.dam_id, ownerId);

    for (const calf of calves) {
      const status = calf.outcome === "stillborn" ? "deceased" : "active";
      db.prepare(
        `INSERT INTO livestock
         (id, owner_id, name, type, breed, age_years, date_added, category, tag_number, sex, dam_id, status, notes, date_of_birth, is_birth_date_estimated, has_calved)
         VALUES (?, ?, ?, 'Cattle', '', 0, ?, 'calf', ?, ?, ?, ?, '', ?, 0, 0)`
      ).run(calf.id, ownerId, calf.name, data.calving_date, calf.tag, calf.sex, data.dam_id, status, data.calving_date);

      insertReproductionPopulationEvent({
        id: crypto.randomUUID(), ownerId, species: "cattle", targetId: calf.id,
        targetName: calf.name, eventType: "addition", date: data.calving_date,
        notes: `Birth from calving event ${id}`,
      });
      if (calf.outcome === "stillborn") {
        insertReproductionPopulationEvent({
          id: crypto.randomUUID(), ownerId, species: "cattle", targetId: calf.id,
          targetName: calf.name, eventType: "death", date: data.calving_date,
          notes: `Stillborn from calving event ${id}`,
        });
      }
    }

    return { changes: 1 };
  });
  return run.immediate();
}

export function confirmLivestockCalvings(
  ownerId: string,
  changedBy: string,
  confirmations: LivestockCalvingConfirmation[],
): { changes: number } {
  const run = db.transaction(() => {
    const animals = confirmations.map((confirmation) => {
      const animal = db.prepare(
        `SELECT id, name, sex, status, date_of_birth, prior_calvings, first_calved_on, category, has_calved
         FROM livestock WHERE id = ? AND owner_id = ?`
      ).get(confirmation.livestock_id, ownerId) as {
        id: string; name: string; sex: string; status: string; date_of_birth: string;
        prior_calvings: number; first_calved_on: string | null; category: string; has_calved: number;
      } | undefined;
      if (!animal) throw new ReproductionError("CONFIRMATION_TARGET_NOT_FOUND");
      if (String(animal.sex).toLowerCase() !== "female" || ["sold", "deceased", "transferred"].includes(animal.status)) {
        throw new ReproductionError("CONFIRMATION_TARGET_INVALID");
      }
      if (
        confirmation.first_calved_on &&
        animal.date_of_birth &&
        confirmation.first_calved_on < animal.date_of_birth.slice(0, 10)
      ) {
        throw new ReproductionError("CONFIRMATION_DATE_BEFORE_BIRTH");
      }
      return { animal, confirmation };
    });

    const insertAudit = db.prepare(
      `INSERT INTO event_audit_log
       (id, owner_id, event_id, action, changed_by, changed_at, before_state, after_state)
       VALUES (?, ?, ?, 'update', ?, ?, ?, ?)`
    );
    const updateAnimal = db.prepare(
      `UPDATE livestock
       SET prior_calvings = ?, first_calved_on = ?, has_calved = 1, category = 'cow'
       WHERE id = ? AND owner_id = ?`
    );
    const changedAt = new Date().toISOString();
    for (const { animal, confirmation } of animals) {
      const firstCalvedOn = confirmation.first_calved_on || null;
      updateAnimal.run(confirmation.prior_calvings, firstCalvedOn, animal.id, ownerId);
      insertAudit.run(
        crypto.randomUUID(),
        ownerId,
        animal.id,
        changedBy,
        changedAt,
        JSON.stringify({
          prior_calvings: animal.prior_calvings,
          first_calved_on: animal.first_calved_on,
          category: animal.category,
          has_calved: animal.has_calved,
        }),
        JSON.stringify({
          prior_calvings: confirmation.prior_calvings,
          first_calved_on: firstCalvedOn,
          category: "cow",
          has_calved: 1,
        }),
      );
    }
    return { changes: animals.length };
  });
  return run.immediate();
}

export function deleteCalving(id: string, ownerId: string): { changes: number } {
  const run = db.transaction(() => {
    const event = db.prepare(
      `SELECT dam_id, calving_date, calf_id, calf_ids FROM calving_events WHERE id = ? AND owner_id = ?`
    ).get(id, ownerId) as { dam_id: string; calving_date: string; calf_id: string; calf_ids: string } | undefined;
    if (!event) return { changes: 0 };
    const milk = db.prepare(
      `SELECT id FROM production WHERE owner_id = ? AND target_id = ? AND type = 'milk' AND date >= ? LIMIT 1`
    ).get(ownerId, event.dam_id, event.calving_date);
    if (milk) throw new ReproductionError("CALVING_HAS_MILK");

    const calfIds = calvingCalfIds(event.calf_ids, event.calf_id);
    const dependencies: string[] = [];
    for (const calfId of calfIds) {
      const calf = db.prepare(
        "SELECT id, name, tag_number FROM livestock WHERE id = ? AND owner_id = ?"
      ).get(calfId, ownerId) as { id: string; name: string; tag_number: string } | undefined;
      const calfName = calf?.name || calfId;
      const birthNote = `Birth from calving event ${id}`;
      const stillbornNote = `Stillborn from calving event ${id}`;
      const production = db.prepare(
        "SELECT id FROM production WHERE owner_id = ? AND target_id = ?"
      ).all(ownerId, calfId) as { id: string }[];
      const feeding = calf
        ? db.prepare(
          `SELECT id FROM feeding WHERE owner_id = ? AND LOWER(TRIM(group_name)) IN (?, ?, ?)`
        ).all(ownerId, calfId.toLowerCase(), calf.name.trim().toLowerCase(), calf.tag_number.trim().toLowerCase()) as { id: string }[]
        : [];
      const vaccinations = db.prepare(
        "SELECT id FROM vaccinations WHERE owner_id = ? AND target_id = ?"
      ).all(ownerId, calfId) as { id: string }[];
      const population = db.prepare(
        `SELECT id FROM population_events
         WHERE owner_id = ? AND species = 'cattle' AND target_id = ?
           AND NOT ((event_type = 'addition' AND notes = ?) OR (event_type = 'death' AND notes = ?))`
      ).all(ownerId, calfId, birthNote, stillbornNote) as { id: string }[];
      const calvings = db.prepare(
        "SELECT id FROM calving_events WHERE owner_id = ? AND dam_id = ? AND id <> ?"
      ).all(ownerId, calfId, id) as { id: string }[];
      for (const row of production) dependencies.push(`${calfName}: production record ${row.id}`);
      for (const row of feeding) dependencies.push(`${calfName}: feeding record ${row.id}`);
      for (const row of vaccinations) dependencies.push(`${calfName}: vaccination record ${row.id}`);
      for (const row of population) dependencies.push(`${calfName}: population event ${row.id}`);
      for (const row of calvings) dependencies.push(`${calfName}: calving event ${row.id}`);
    }
    if (dependencies.length > 0) throw new ReproductionError("CALVING_CALF_DEPENDENCIES", dependencies);

    for (const calfId of calfIds) {
      const birthNote = `Birth from calving event ${id}`;
      const stillbornNote = `Stillborn from calving event ${id}`;
      db.prepare(
        `DELETE FROM population_events
         WHERE owner_id = ? AND species = 'cattle' AND target_id = ?
           AND ((event_type = 'addition' AND notes = ?) OR (event_type = 'death' AND notes = ?))`
      ).run(ownerId, calfId, birthNote, stillbornNote);
      db.prepare("DELETE FROM livestock WHERE id = ? AND owner_id = ?").run(calfId, ownerId);
    }
    const deleted = db.prepare("DELETE FROM calving_events WHERE id = ? AND owner_id = ?").run(id, ownerId);
    const remaining = db.prepare(
      `SELECT calving_date FROM calving_events
       WHERE owner_id = ? AND dam_id = ? AND calving_date <= ? ORDER BY calving_date DESC LIMIT 1`
    ).get(ownerId, event.dam_id, getNairobiToday()) as { calving_date: string } | undefined;
    const dam = db.prepare(
      "SELECT date_of_birth FROM livestock WHERE id = ? AND owner_id = ?"
    ).get(event.dam_id, ownerId) as { date_of_birth: string } | undefined;
    if (dam) {
      const hasCalved = Boolean(remaining);
      const months = getCalendarMonthsBetween(String(dam.date_of_birth ?? ""), getNairobiToday());
      const category = hasCalved ? "cow" : months < 12 ? "calf" : "heifer";
      db.prepare("UPDATE livestock SET has_calved = ?, category = ? WHERE id = ? AND owner_id = ?")
        .run(hasCalved ? 1 : 0, category, event.dam_id, ownerId);
    }
    return { changes: Number(deleted.changes) };
  });
  return run.immediate();
}

function sameHarvest(row: Record<string, unknown>, data: HarvestInput): boolean {
  return row.target_id === data.target_id && row.target_name === data.target_name &&
    row.species === data.species && row.date === data.date &&
    Number(row.count_harvested) === data.count_harvested &&
    Number(row.total_weight_kg) === data.total_weight_kg &&
    Number(row.average_weight_kg) === data.average_weight_kg &&
    Number(row.selling_price_per_kg) === data.selling_price_per_kg &&
    Number(row.total_revenue) === data.total_revenue &&
    row.destination === data.destination && row.notes === data.notes;
}

function harvestTarget(ownerId: string, data: HarvestInput): { initialCount: number; dateAdded: string; birthDate?: string; damId?: string } {
  const row = data.species === "poultry"
    ? db.prepare("SELECT initial_count, current_count, date_added FROM poultry_batches WHERE id = ? AND owner_id = ?").get(data.target_id, ownerId) as { initial_count: number; current_count: number; date_added: string } | undefined
    : db.prepare("SELECT dam_id, date_of_birth, date_added FROM livestock WHERE id = ? AND owner_id = ?").get(data.target_id, ownerId) as { dam_id: string; date_of_birth: string; date_added: string } | undefined;
  if (!row) throw new ReproductionError("HARVEST_TARGET_NOT_FOUND");
  return {
    initialCount: data.species === "poultry" ? Number((row as { initial_count: number }).initial_count) : 1,
    dateAdded: row.date_added,
    birthDate: data.species === "cattle" ? (row as { date_of_birth: string }).date_of_birth : undefined,
    damId: data.species === "cattle" ? (row as { dam_id: string }).dam_id : undefined,
  };
}

function harvestInitialCount(
  data: HarvestInput,
  target: { initialCount: number; birthDate?: string; damId?: string },
  events: readonly PopulationEventLike[],
  asOfDate = data.date,
): number {
  return data.species === "cattle"
    ? livestockInitialCount(target.damId, target.birthDate, events, asOfDate)
    : target.initialCount;
}

function refreshHarvestSnapshot(ownerId: string, data: HarvestInput, target: { initialCount: number; birthDate?: string; damId?: string }): void {
  const events = populationEventsFor(ownerId, data.species, data.target_id);
  setPopulationSnapshot(ownerId, data.species, data.target_id, target.initialCount, events, target.damId, target.birthDate);
}

export function recordHarvest(id: string, ownerId: string, data: HarvestInput, idempotencyKey: string): { id: string; replayed: boolean } {
  const run = db.transaction(() => {
    if (idempotencyKey) {
      const previous = db.prepare(
        "SELECT * FROM meat_production WHERE owner_id = ? AND idempotency_key = ?"
      ).get(ownerId, idempotencyKey) as Record<string, unknown> | undefined;
      if (previous) {
        if (!sameHarvest(previous, data) || Boolean(previous.income_id) !== Boolean(data.record_income)) {
          throw new ReproductionError("IDEMPOTENCY_KEY_CONFLICT");
        }
        return { id: String(previous.id), replayed: true };
      }
    }
    const target = harvestTarget(ownerId, data);
    if (data.date < target.dateAdded.slice(0, 10)) throw new ReproductionError("HARVEST_BEFORE_TARGET");
    const existing = populationEventsFor(ownerId, data.species, data.target_id);
    const initialCount = harvestInitialCount(data, target, existing);
    if (data.species === "poultry") {
      const cached = Number((db.prepare("SELECT current_count FROM poultry_batches WHERE id = ? AND owner_id = ?").get(data.target_id, ownerId) as { current_count: number }).current_count);
      if (cached !== populationAtDate(target.initialCount, existing, getNairobiToday())) {
        throw new ReproductionError("POPULATION_SNAPSHOT_REQUIRES_BACKFILL");
      }
    }
    const rule = validateHarvest({ initialCount, events: existing, date: data.date, count: data.count_harvested });
    if (rule) throw new ReproductionError(rule);

    db.prepare(
      `INSERT INTO meat_production
       (id, owner_id, target_id, target_name, species, date, count_harvested, total_weight_kg, average_weight_kg, selling_price_per_kg, total_revenue, destination, notes, event_id, idempotency_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)`
    ).run(id, ownerId, data.target_id, data.target_name, data.species, data.date, data.count_harvested, data.total_weight_kg, data.average_weight_kg, data.selling_price_per_kg, data.total_revenue, data.destination, data.notes, idempotencyKey);

    const eventId = crypto.randomUUID();
    const eventType = harvestEventType(data.destination);
    const events = [...existing, { id: eventId, event_type: eventType, count: data.count_harvested, date: data.date }];
    db.prepare(
      `INSERT INTO population_events (id, owner_id, species, target_id, target_name, event_type, count, date, reason, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'meat_harvest', ?)`
    ).run(eventId, ownerId, data.species, data.target_id, data.target_name, eventType, data.count_harvested, data.date, data.notes);
    db.prepare(
      `INSERT INTO event_audit_log (id, owner_id, event_id, action, changed_by, changed_at, before_state, after_state)
       VALUES (?, ?, ?, 'create', ?, ?, '{}', ?)`
    ).run(crypto.randomUUID(), ownerId, eventId, ownerId, new Date().toISOString(), JSON.stringify(data));
    db.prepare("UPDATE meat_production SET event_id = ? WHERE id = ? AND owner_id = ?").run(eventId, id, ownerId);
    if (data.record_income && data.destination === "sold" && data.selling_price_per_kg > 0) {
      const incomeId = crypto.randomUUID();
      db.prepare(
        `INSERT INTO income (id, owner_id, category, description, amount, date, quantity, unit)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'kg')`
      ).run(
        incomeId, ownerId,
        data.species === "poultry" ? "Poultry Meat Sales" : "Livestock Meat Sales",
        `${data.target_name} meat harvest`,
        data.total_revenue, data.date, data.total_weight_kg,
      );
      db.prepare("UPDATE meat_production SET income_id = ? WHERE id = ? AND owner_id = ?").run(incomeId, id, ownerId);
    }
    refreshHarvestSnapshot(ownerId, data, target);
    return { id, replayed: false };
  });
  return run.immediate();
}

export function updateHarvest(id: string, ownerId: string, data: HarvestInput): { changes: number } {
  const run = db.transaction(() => {
    const current = db.prepare("SELECT * FROM meat_production WHERE id = ? AND owner_id = ?").get(id, ownerId) as Record<string, unknown> | undefined;
    if (!current) return { changes: 0 };
    if (current.target_id !== data.target_id || current.species !== data.species) throw new ReproductionError("INVALID_RECORD");
    const target = harvestTarget(ownerId, data);
    if (data.date < target.dateAdded.slice(0, 10)) throw new ReproductionError("HARVEST_BEFORE_TARGET");
    const previousEventId = String(current.event_id ?? "");
    const allEvents = populationEventsFor(ownerId, data.species, data.target_id);
    const previousEvents = allEvents.filter((event) => event.id !== previousEventId);
    const initialCount = harvestInitialCount(data, target, previousEvents);
    const rule = validateHarvest({ initialCount, events: previousEvents, date: data.date, count: data.count_harvested, eventId: previousEventId });
    if (rule) throw new ReproductionError(rule);

    const eventId = previousEventId || crypto.randomUUID();
    const eventType = harvestEventType(data.destination);
    const proposed = [...previousEvents, { id: eventId, event_type: eventType, count: data.count_harvested, date: data.date }];
    if (previousEventId) {
      db.prepare(
        "UPDATE population_events SET target_name = ?, event_type = ?, count = ?, date = ?, notes = ? WHERE id = ? AND owner_id = ?"
      ).run(data.target_name, eventType, data.count_harvested, data.date, data.notes, previousEventId, ownerId);
    } else {
      db.prepare(
        `INSERT INTO population_events (id, owner_id, species, target_id, target_name, event_type, count, date, reason, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'meat_harvest', ?)`
      ).run(eventId, ownerId, data.species, data.target_id, data.target_name, eventType, data.count_harvested, data.date, data.notes);
    }
    const updated = db.prepare(
      `UPDATE meat_production SET target_name = ?, date = ?, count_harvested = ?, total_weight_kg = ?, average_weight_kg = ?, selling_price_per_kg = ?, total_revenue = ?, destination = ?, notes = ?, event_id = ?
       WHERE id = ? AND owner_id = ?`
    ).run(data.target_name, data.date, data.count_harvested, data.total_weight_kg, data.average_weight_kg, data.selling_price_per_kg, data.total_revenue, data.destination, data.notes, eventId, id, ownerId);
    const incomeId = String(current.income_id ?? "");
    if (data.record_income && data.destination === "sold" && data.selling_price_per_kg > 0) {
      const incomeValues = [
        data.species === "poultry" ? "Poultry Meat Sales" : "Livestock Meat Sales",
        `${data.target_name} meat harvest`,
        data.total_revenue,
        data.date,
        data.total_weight_kg,
      ];
      if (incomeId) {
        db.prepare(
          "UPDATE income SET category = ?, description = ?, amount = ?, date = ?, quantity = ?, unit = 'kg' WHERE id = ? AND owner_id = ?"
        ).run(...incomeValues, incomeId, ownerId);
      } else {
        const newIncomeId = crypto.randomUUID();
        db.prepare(
          `INSERT INTO income (id, owner_id, category, description, amount, date, quantity, unit)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'kg')`
        ).run(newIncomeId, ownerId, ...incomeValues);
        db.prepare("UPDATE meat_production SET income_id = ? WHERE id = ? AND owner_id = ?").run(newIncomeId, id, ownerId);
      }
    } else if (incomeId) {
      db.prepare("DELETE FROM income WHERE id = ? AND owner_id = ?").run(incomeId, ownerId);
      db.prepare("UPDATE meat_production SET income_id = '' WHERE id = ? AND owner_id = ?").run(id, ownerId);
    }
    if (previousEventId) {
      db.prepare(
        `INSERT INTO event_audit_log (id, owner_id, event_id, action, changed_by, changed_at, before_state, after_state)
         VALUES (?, ?, ?, 'update', ?, ?, ?, ?)`
      ).run(crypto.randomUUID(), ownerId, eventId, ownerId, new Date().toISOString(), JSON.stringify(current), JSON.stringify(data));
    } else {
      db.prepare(
        `INSERT INTO event_audit_log (id, owner_id, event_id, action, changed_by, changed_at, before_state, after_state)
         VALUES (?, ?, ?, 'create', ?, ?, '{}', ?)`
      ).run(crypto.randomUUID(), ownerId, eventId, ownerId, new Date().toISOString(), JSON.stringify(data));
    }
    setPopulationSnapshot(ownerId, data.species, data.target_id, target.initialCount, proposed, target.damId, target.birthDate);
    return { changes: Number(updated.changes) };
  });
  return run.immediate();
}

export function deleteHarvest(id: string, ownerId: string): { changes: number } {
  const run = db.transaction(() => {
    const current = db.prepare("SELECT * FROM meat_production WHERE id = ? AND owner_id = ?").get(id, ownerId) as Record<string, unknown> | undefined;
    if (!current) return { changes: 0 };
    const data: HarvestInput = {
      target_id: String(current.target_id),
      target_name: String(current.target_name),
      species: current.species as "poultry" | "cattle",
      date: String(current.date),
      count_harvested: Number(current.count_harvested),
      total_weight_kg: Number(current.total_weight_kg),
      average_weight_kg: Number(current.average_weight_kg),
      selling_price_per_kg: Number(current.selling_price_per_kg),
      total_revenue: Number(current.total_revenue),
      destination: String(current.destination),
      notes: String(current.notes),
      record_income: Boolean(current.income_id),
    };
    const target = harvestTarget(ownerId, data);
    const eventId = String(current.event_id ?? "");
    if (current.income_id) {
      db.prepare("DELETE FROM income WHERE id = ? AND owner_id = ?").run(String(current.income_id), ownerId);
    }
    if (eventId) {
      db.prepare("DELETE FROM population_events WHERE id = ? AND owner_id = ?").run(eventId, ownerId);
      db.prepare("INSERT INTO event_audit_log (id, owner_id, event_id, action, changed_by, changed_at, before_state, after_state) VALUES (?, ?, ?, 'delete', ?, ?, ?, '{}')")
        .run(crypto.randomUUID(), ownerId, eventId, ownerId, new Date().toISOString(), JSON.stringify(current));
    }
    const deleted = db.prepare("DELETE FROM meat_production WHERE id = ? AND owner_id = ?").run(id, ownerId);
    refreshHarvestSnapshot(ownerId, data, target);
    return { changes: Number(deleted.changes) };
  });
  return run.immediate();
}
