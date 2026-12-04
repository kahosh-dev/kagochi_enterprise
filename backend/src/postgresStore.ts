import crypto from "node:crypto";
import type { PoolClient } from "pg";
import { postgresPool } from "./postgres.js";
import { resourceTables } from "./store.js";
import type {
  AdminUserRow,
  CalvingInput,
  FarmRow,
  FarmStore,
  HarvestInput,
  RecordRow,
  RecordValues,
  ResourceName,
  StoreResult,
  UserRow,
} from "./store.js";
import { DEFAULT_VACCINES } from "./vaccineDefaults.js";
import { DEFAULT_FEED_TYPES } from "./feedTypeDefaults.js";
import { getCalendarMonthsBetween, getNairobiToday } from "./age.js";
import { hasNonNegativePopulation, livestockInitialCount, livestockStatusFromEvents, populationAtDate, type PopulationEventLike } from "./population.js";
import { calvingCalfIds, harvestEventType, ReproductionError, validateCalving, validateHarvest } from "./reproduction.js";

function getPool() {
  if (!postgresPool) {
    throw new Error("PostgreSQL pool is not initialized. Verify that DATABASE_URL is configured.");
  }
  return postgresPool;
}

function result(changes: number | null): StoreResult {
  return { changes: changes ?? 0 };
}

function normalizeEmail(email: string): string {
  return email.toLowerCase().trim();
}

async function withTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const value = await work(client);
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function pgPopulationEvents(
  client: PoolClient,
  ownerId: string,
  species: "poultry" | "cattle",
  targetId: string,
): Promise<PopulationEventLike[]> {
  const events = await client.query<PopulationEventLike>(
    `SELECT id, event_type, count, date FROM population_events
     WHERE owner_id = $1 AND species = $2 AND target_id = $3
     ORDER BY date, id FOR UPDATE`,
    [ownerId, species, targetId],
  );
  return events.rows;
}

async function insertPgReproductionEvent(
  client: PoolClient,
  input: {
    id: string;
    ownerId: string;
    species: "poultry" | "cattle";
    targetId: string;
    targetName: string;
    eventType: "addition" | "death" | "sale";
    date: string;
    notes: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO population_events (id, owner_id, species, target_id, target_name, event_type, count, date, reason, notes)
     VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $8, $9)`,
    [input.id, input.ownerId, input.species, input.targetId, input.targetName, input.eventType, input.date, "reproduction_or_harvest", input.notes],
  );
  await client.query(
    `INSERT INTO event_audit_log (id, owner_id, event_id, action, changed_by, changed_at, before_state, after_state)
     VALUES ($1, $2, $3, 'create', $2, $4, '{}', $5)`,
    [crypto.randomUUID(), input.ownerId, input.id, new Date().toISOString(), JSON.stringify(input)],
  );
}

async function refreshPgHarvestSnapshot(
  client: PoolClient,
  ownerId: string,
  data: HarvestInput,
  initialCount: number,
  damId?: string,
  birthDate?: string,
): Promise<void> {
  const events = await pgPopulationEvents(client, ownerId, data.species, data.target_id);
  if (data.species === "poultry") {
    await client.query(
      "UPDATE poultry_batches SET current_count = $1 WHERE id = $2 AND owner_id = $3",
      [Math.max(0, populationAtDate(initialCount, events, getNairobiToday())), data.target_id, ownerId],
    );
    return;
  }
  const baseCount = livestockInitialCount(damId, birthDate, events);
  await client.query(
    "UPDATE livestock SET status = $1 WHERE id = $2 AND owner_id = $3",
    [livestockStatusFromEvents(events, getNairobiToday(), baseCount), data.target_id, ownerId],
  );
}

async function getPgHarvestTarget(
  client: PoolClient,
  ownerId: string,
  data: HarvestInput,
): Promise<{ initialCount: number; dateAdded: string; birthDate?: string; damId?: string; currentCount?: number }> {
  if (data.species === "poultry") {
    const query = await client.query<{ initial_count: number; current_count: number; date_added: string }>(
      `SELECT initial_count, current_count, date_added FROM poultry_batches
       WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
      [data.target_id, ownerId],
    );
    const row = query.rows[0];
    if (!row) throw new ReproductionError("HARVEST_TARGET_NOT_FOUND");
    return { initialCount: Number(row.initial_count), currentCount: Number(row.current_count), dateAdded: row.date_added };
  }
  const query = await client.query<{ dam_id: string; date_of_birth: string; date_added: string }>(
    `SELECT dam_id, date_of_birth, date_added FROM livestock
     WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
    [data.target_id, ownerId],
  );
  const row = query.rows[0];
  if (!row) throw new ReproductionError("HARVEST_TARGET_NOT_FOUND");
  return { initialCount: 1, dateAdded: row.date_added, birthDate: row.date_of_birth, damId: row.dam_id };
}

function pgHarvestInitialCount(
  data: HarvestInput,
  target: { initialCount: number; birthDate?: string; damId?: string },
  events: readonly PopulationEventLike[],
  asOfDate = data.date,
): number {
  return data.species === "cattle"
    ? livestockInitialCount(target.damId, target.birthDate, events, asOfDate)
    : target.initialCount;
}

export function orderedValues(
  resource: ResourceName,
  values: RecordValues,
): (string | number | null)[] {
  return resourceTables[resource].columns.map((column) => {
    const value = values[column];

    if ((column === "kg_per_unit" || column === "kg_per_unit_override") && (value === undefined || value === null)) return null;
    if (value !== undefined && value !== null) {
      return value;
    }

    if (column === "stage") return "adult";
    if (column === "category") return "cow";
    if (column === "sex") return "female";
    if (column === "status") return resource === "livestock" ? "active" : "upcoming";
    if (column === "destination") return "produced";
    if (column === "default_unit") return "kg";
    if (column === "kg_per_unit" || column === "kg_per_unit_override") return null;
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

export const postgresStore: FarmStore = {
  async executeInTransaction<T>(callback: (client: any) => Promise<T>): Promise<T> {
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      const result = await callback(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  },

  async findUserByEmail(email): Promise<UserRow | undefined> {
    const query = await getPool().query<UserRow>(
      `SELECT id, name, email, password_hash, role, token_version, created_at
       FROM users WHERE LOWER(email) = LOWER($1)`,
      [normalizeEmail(email)],
    );

    return query.rows[0];
  },

  async findUserById(id): Promise<UserRow | undefined> {
    const query = await getPool().query<UserRow>(
      `SELECT id, name, email, password_hash, role, token_version, created_at
       FROM users WHERE id = $1`,
      [id],
    );

    return query.rows[0];
  },

  async createUser(id, name, email, passwordHash, role = "farmer") {
    const query = await getPool().query(
      `INSERT INTO users
         (id, name, email, password_hash, role, token_version, created_at)
       VALUES ($1, $2, $3, $4, $5, 0, $6)`,
      [
        id,
        name.trim(),
        normalizeEmail(email),
        passwordHash,
        role,
        new Date().toISOString(),
      ],
    );

    return result(query.rowCount);
  },

  async incrementTokenVersion(id) {
    const query = await getPool().query(
      `UPDATE users SET token_version = token_version + 1 WHERE id = $1`,
      [id],
    );

    return result(query.rowCount);
  },

  async setUserPassword(id, passwordHash) {
    const query = await getPool().query(
      `UPDATE users
       SET password_hash = $1, token_version = token_version + 1
       WHERE id = $2`,
      [passwordHash, id],
    );

    return result(query.rowCount);
  },

  async setUserRole(id, role) {
    const query = await getPool().query(
      `UPDATE users SET role = $1 WHERE id = $2`,
      [role, id],
    );

    return result(query.rowCount);
  },

  async countAdmins(): Promise<number> {
    const query = await getPool().query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM users WHERE role = 'admin'`,
    );

    return Number(query.rows[0]?.count ?? 0);
  },

  async getAllUsers(): Promise<AdminUserRow[]> {
    const query = await getPool().query<AdminUserRow>(
      `SELECT id, name, email, role, created_at
       FROM users ORDER BY created_at DESC`,
    );

    return query.rows;
  },

  async adminUpdateUser(id, name, email, role) {
    const query = await getPool().query(
      `UPDATE users SET name = $1, email = $2, role = $3 WHERE id = $4`,
      [name.trim(), normalizeEmail(email), role, id],
    );

    return result(query.rowCount);
  },

  async adminDeleteUser(id) {
    const query = await getPool().query(
      `DELETE FROM users WHERE id = $1`,
      [id],
    );

    return result(query.rowCount);
  },

  async createFarm(id, ownerId, farmName, location, phone) {
    const query = await getPool().query(
      `INSERT INTO farms
         (id, owner_id, farm_name, location, phone, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        id,
        ownerId,
        farmName.trim(),
        location.trim(),
        phone.trim(),
        new Date().toISOString(),
      ],
    );

    return result(query.rowCount);
  },

  async findFarmByOwnerId(ownerId): Promise<FarmRow | undefined> {
    const query = await getPool().query<FarmRow>(
      `SELECT id, farm_name, location, phone, created_at
       FROM farms WHERE owner_id = $1 LIMIT 1`,
      [ownerId],
    );

    return query.rows[0];
  },

  async listRecords(
    resource,
    ownerId,
  ): Promise<RecordRow[]> {
    if (resource === "vaccines") {
      try {
        const countCheck = await getPool().query<{ count: string }>(
          `SELECT COUNT(*) as count FROM vaccines WHERE owner_id = $1`,
          [ownerId]
        );
        if (parseInt(countCheck.rows[0]?.count || "0") === 0) {
          for (const v of DEFAULT_VACCINES) {
            await getPool().query(
              `INSERT INTO vaccines (id, owner_id, species, name, disease, default_method, notes, is_active)
               VALUES ($1, $2, $3, $4, $5, $6, $7, 1)`,
              [crypto.randomUUID(), ownerId, v.species, v.name, v.disease, v.default_method, v.notes]
            );
          }
        }
      } catch {
        // ignore if table not initialized
      }
    }

    if (resource === "feed_types") {
      try {
        const countCheck = await getPool().query<{ count: string }>(
          `SELECT COUNT(*) as count FROM feed_types WHERE owner_id = $1`,
          [ownerId]
        );
        if (parseInt(countCheck.rows[0]?.count || "0") === 0) {
          for (const ft of DEFAULT_FEED_TYPES) {
            await getPool().query(
              `INSERT INTO feed_types (id, owner_id, animal_type, category, name, default_unit, kg_per_unit, is_active)
               VALUES ($1, $2, $3, $4, $5, $6, $7, 1)`,
              [crypto.randomUUID(), ownerId, ft.animal_type, ft.category, ft.name, ft.default_unit, ft.kg_per_unit ?? null]
            );
          }
        }
        for (const ft of DEFAULT_FEED_TYPES) {
          if (ft.kg_per_unit) {
            await getPool().query(
              "UPDATE feed_types SET kg_per_unit = $1 WHERE owner_id = $2 AND animal_type = $3 AND name = $4 AND kg_per_unit IS NULL",
              [ft.kg_per_unit, ownerId, ft.animal_type, ft.name],
            );
          }
        }
      } catch {
        // ignore if table not initialized
      }
    }

    const { table, columns, dateColumn } = resourceTables[resource];

    const query = await getPool().query<RecordRow>(
      `SELECT id, ${columns.join(", ")}
       FROM ${table}
       WHERE owner_id = $1
       ORDER BY ${dateColumn} DESC, id DESC`,
      [ownerId],
    );

    return query.rows;
  },

  async listRecordsForPeriod(resource, ownerId, from, to): Promise<RecordRow[]> {
    const { table, columns, dateColumn } = resourceTables[resource];
    const predicates = ["owner_id = $1", `${dateColumn} <= $2`];
    const values: string[] = [ownerId, to];
    if (from) {
      predicates.push(`${dateColumn} >= $3`);
      values.push(from);
    }
    const query = await getPool().query<RecordRow>(
      `SELECT id, ${columns.join(", ")} FROM ${table} WHERE ${predicates.join(" AND ")} ORDER BY ${dateColumn} DESC, id DESC`,
      values,
    );
    return query.rows;
  },

  async createRecord(resource, id, ownerId, values) {
    const { table, columns } = resourceTables[resource];
    const placeholders = columns.map((_, index) => `$${index + 3}`).join(", ");
    const names = ["id", "owner_id", ...columns].join(", ");

    const query = await getPool().query(
      `INSERT INTO ${table} (${names})
       VALUES ($1, $2, ${placeholders})`,
      [id, ownerId, ...orderedValues(resource, values)],
    );

    return result(query.rowCount);
  },

  async updateRecord(resource, id, ownerId, values) {
    const { table, columns } = resourceTables[resource];
    const assignments = columns
      .map((column, index) => `${column} = $${index + 1}`)
      .join(", ");

    const query = await getPool().query(
      `UPDATE ${table} SET ${assignments}
       WHERE id = $${columns.length + 1}
         AND owner_id = $${columns.length + 2}`,
      [...orderedValues(resource, values), id, ownerId],
    );

    return result(query.rowCount);
  },

  async deleteRecord(resource, id, ownerId) {
    const { table } = resourceTables[resource];

    const query = await getPool().query(
      `DELETE FROM ${table} WHERE id = $1 AND owner_id = $2`,
      [id, ownerId],
    );

    return result(query.rowCount);
  },

  async listPopulationEvents(ownerId, species, targetId, from, to) {
    let sql = `SELECT id, owner_id, species, target_id, target_name, event_type, count, date, reason, notes
               FROM population_events WHERE owner_id = $1`;
    const params: unknown[] = [ownerId];
    if (species)  { sql += ` AND species = $${params.length + 1}`;   params.push(species); }
    if (targetId) { sql += ` AND target_id = $${params.length + 1}`; params.push(targetId); }
    if (from) { sql += ` AND date >= $${params.length + 1}`; params.push(from); }
    if (to) { sql += ` AND date <= $${params.length + 1}`; params.push(to); }
    sql += ` ORDER BY date DESC, id DESC`;
    const query = await getPool().query(sql, params);
    return query.rows;
  },

  async createPopulationEvent(id, ownerId, data, options = {}) {
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      let initialCount: number;
      let dateAdded: string;
      let damId = "";
      let birthDate = "";
      if (data.species === "poultry") {
        const target = await client.query<{ initial_count: number; date_added: string }>(
          `SELECT initial_count, current_count, date_added FROM poultry_batches WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
          [data.target_id, ownerId],
        );
        if (!target.rows[0]) throw new Error("POPULATION_TARGET_NOT_FOUND");
        initialCount = Number(target.rows[0].initial_count);
        dateAdded = target.rows[0].date_added;
      } else {
        const target = await client.query<{ date_added: string; dam_id: string; date_of_birth: string }>(
          `SELECT date_added, dam_id, date_of_birth FROM livestock WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
          [data.target_id, ownerId],
        );
        if (!target.rows[0]) throw new Error("POPULATION_TARGET_NOT_FOUND");
        if (data.count !== 1) throw new Error("CATTLE_EVENT_COUNT_MUST_BE_ONE");
        if (data.event_type === "addition") throw new Error("CATTLE_ADDITION_REQUIRES_ANIMAL_RECORD");
        initialCount = 1;
        dateAdded = target.rows[0].date_added;
        damId = target.rows[0].dam_id;
        birthDate = target.rows[0].date_of_birth;
      }
      if (data.date < String(dateAdded).slice(0, 10)) throw new Error("POPULATION_EVENT_BEFORE_TARGET");
      const existing = await client.query<PopulationEventLike>(
        `SELECT id, event_type, count, date FROM population_events WHERE owner_id = $1 AND species = $2 AND target_id = $3 FOR UPDATE`,
        [ownerId, data.species, data.target_id],
      );
      if (data.species === "cattle") initialCount = livestockInitialCount(damId, birthDate, existing.rows);
      if (!options.allowSnapshotReconciliation) {
        if (data.species === "poultry" && Number((await client.query<{ current_count: number }>(`SELECT current_count FROM poultry_batches WHERE id = $1 AND owner_id = $2`, [data.target_id, ownerId])).rows[0]?.current_count ?? 0) !== populationAtDate(initialCount, existing.rows, getNairobiToday())) {
          throw new Error("POPULATION_SNAPSHOT_REQUIRES_BACKFILL");
        }
        if (data.species === "cattle") {
          const status = (await client.query<{ status: string }>(`SELECT status FROM livestock WHERE id = $1 AND owner_id = $2`, [data.target_id, ownerId])).rows[0]?.status ?? "active";
          if (status !== livestockStatusFromEvents(existing.rows, getNairobiToday(), initialCount)) throw new Error("POPULATION_SNAPSHOT_REQUIRES_BACKFILL");
        }
      }
      const proposed: PopulationEventLike[] = [...existing.rows, { id, event_type: data.event_type, count: data.count, date: data.date }];
      if (!hasNonNegativePopulation(initialCount, proposed)) throw new Error("NEGATIVE_POPULATION");
      await client.query(
        `INSERT INTO population_events (id, owner_id, species, target_id, target_name, event_type, count, date, reason, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [id, ownerId, data.species, data.target_id, data.target_name, data.event_type, data.count, data.date, data.reason, data.notes],
      );
      await client.query(
        `INSERT INTO event_audit_log (id, owner_id, event_id, action, changed_by, changed_at, before_state, after_state)
         VALUES ($1, $2, $3, 'create', $2, $4, $5, $6)`,
        [crypto.randomUUID(), ownerId, id, new Date().toISOString(), JSON.stringify({}), JSON.stringify(data)],
      );
      const liveCount = Math.max(0, populationAtDate(initialCount, proposed, getNairobiToday()));
      if (data.species === "poultry") {
        await client.query(`UPDATE poultry_batches SET current_count = $1 WHERE id = $2 AND owner_id = $3`, [liveCount, data.target_id, ownerId]);
      } else {
        await client.query(`UPDATE livestock SET status = $1 WHERE id = $2 AND owner_id = $3`, [livestockStatusFromEvents(proposed, getNairobiToday(), initialCount), data.target_id, ownerId]);
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  },

  async deletePopulationEvent(id, ownerId, action = "delete") {
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      const event = await client.query<{ species: "poultry" | "cattle"; target_id: string; target_name: string; event_type: string; count: number; date: string; reason: string; notes: string }>(
        `SELECT species, target_id, target_name, event_type, count, date, reason, notes FROM population_events WHERE id = $1 AND owner_id = $2`, [id, ownerId],
      );
      const row = event.rows[0];
      if (!row) {
        await client.query("COMMIT");
        return result(0);
      }
      const targetLock = row.species === "poultry"
        ? await client.query(`SELECT id FROM poultry_batches WHERE id = $1 AND owner_id = $2 FOR UPDATE`, [row.target_id, ownerId])
        : await client.query(`SELECT id FROM livestock WHERE id = $1 AND owner_id = $2 FOR UPDATE`, [row.target_id, ownerId]);
      if (targetLock.rows.length === 0) throw new Error("POPULATION_TARGET_NOT_FOUND");
      const lockedEvent = await client.query(`SELECT id FROM population_events WHERE id = $1 AND owner_id = $2 FOR UPDATE`, [id, ownerId]);
      if (lockedEvent.rows.length === 0) {
        await client.query("COMMIT");
        return result(0);
      }
      const ledgerBefore = await client.query<PopulationEventLike>(
        `SELECT id, event_type, count, date FROM population_events WHERE owner_id = $1 AND species = $2 AND target_id = $3`,
        [ownerId, row.species, row.target_id],
      );
      const remainingEvents = ledgerBefore.rows.filter((item) => item.id !== id);
      let initialCount = row.species === "poultry"
        ? Number((await client.query<{ initial_count: number }>(`SELECT initial_count FROM poultry_batches WHERE id = $1 AND owner_id = $2 FOR UPDATE`, [row.target_id, ownerId])).rows[0]?.initial_count ?? 0)
        : 1;
      let damId = "";
      let birthDate = "";
      if (row.species === "cattle") {
        const animal = await client.query<{ dam_id: string; date_of_birth: string }>(
          `SELECT dam_id, date_of_birth FROM livestock WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
          [row.target_id, ownerId],
        );
        damId = animal.rows[0]?.dam_id ?? "";
        birthDate = animal.rows[0]?.date_of_birth ?? "";
        initialCount = livestockInitialCount(damId, birthDate, ledgerBefore.rows);
      }
      if (!hasNonNegativePopulation(initialCount, remainingEvents)) throw new Error("NEGATIVE_POPULATION");
      if (row.species === "poultry") {
        const current = Number((await client.query<{ current_count: number }>(`SELECT current_count FROM poultry_batches WHERE id = $1 AND owner_id = $2`, [row.target_id, ownerId])).rows[0]?.current_count ?? 0);
        if (current !== populationAtDate(initialCount, ledgerBefore.rows, getNairobiToday())) throw new Error("POPULATION_SNAPSHOT_REQUIRES_BACKFILL");
      } else {
        const status = (await client.query<{ status: string }>(`SELECT status FROM livestock WHERE id = $1 AND owner_id = $2`, [row.target_id, ownerId])).rows[0]?.status ?? "active";
        if (status !== livestockStatusFromEvents(ledgerBefore.rows, getNairobiToday(), initialCount)) throw new Error("POPULATION_SNAPSHOT_REQUIRES_BACKFILL");
      }
      const deleted = await client.query(`DELETE FROM population_events WHERE id = $1 AND owner_id = $2`, [id, ownerId]);
      await client.query(
        `INSERT INTO event_audit_log (id, owner_id, event_id, action, changed_by, changed_at, before_state, after_state)
         VALUES ($1, $2, $3, $4, $2, $5, $6, $7)`,
        [crypto.randomUUID(), ownerId, id, action, new Date().toISOString(), JSON.stringify(row), JSON.stringify({})],
      );
      if (row.species === "poultry") {
        await client.query(`UPDATE poultry_batches SET current_count = $1 WHERE id = $2 AND owner_id = $3`, [Math.max(0, populationAtDate(initialCount, remainingEvents, getNairobiToday())), row.target_id, ownerId]);
      } else {
        const animal = await client.query<{ dam_id: string; date_of_birth: string }>(
          `SELECT dam_id, date_of_birth FROM livestock WHERE id = $1 AND owner_id = $2`,
          [row.target_id, ownerId],
        );
        const baseCount = livestockInitialCount(animal.rows[0]?.dam_id, animal.rows[0]?.date_of_birth, remainingEvents);
        await client.query(`UPDATE livestock SET status = $1 WHERE id = $2 AND owner_id = $3`, [livestockStatusFromEvents(remainingEvents, getNairobiToday(), baseCount), row.target_id, ownerId]);
      }
      await client.query("COMMIT");
      return result(deleted.rowCount);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  },

  async confirmLivestockCalvings(ownerId, changedBy, confirmations) {
    return withTransaction(async (client) => {
      const animals = [];
      for (const confirmation of confirmations) {
        const found = await client.query<{
          id: string; name: string; sex: string; status: string; date_of_birth: string;
          prior_calvings: number; first_calved_on: string | null; category: string; has_calved: number;
        }>(
          `SELECT id, name, sex, status, date_of_birth, prior_calvings, first_calved_on, category, has_calved
           FROM livestock WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
          [confirmation.livestock_id, ownerId],
        );
        const animal = found.rows[0];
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
        animals.push({ animal, confirmation });
      }

      const changedAt = new Date().toISOString();
      for (const { animal, confirmation } of animals) {
        const firstCalvedOn = confirmation.first_calved_on || null;
        await client.query(
          `UPDATE livestock
           SET prior_calvings = $1, first_calved_on = $2, has_calved = 1, category = 'cow'
           WHERE id = $3 AND owner_id = $4`,
          [confirmation.prior_calvings, firstCalvedOn, animal.id, ownerId],
        );
        await client.query(
          `INSERT INTO event_audit_log
           (id, owner_id, event_id, action, changed_by, changed_at, before_state, after_state)
           VALUES ($1, $2, $3, 'update', $4, $5, $6, $7)`,
          [
            crypto.randomUUID(), ownerId, animal.id, changedBy, changedAt,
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
          ],
        );
      }
      return result(animals.length);
    });
  },

  async recordCalving(id, ownerId, data: CalvingInput) {
    return withTransaction(async (client) => {
      const damQuery = await client.query<{
        id: string; name: string; sex: string; status: string; category: string; date_of_birth: string; dam_id: string;
      }>(
        `SELECT id, name, sex, status, category, date_of_birth, dam_id FROM livestock
         WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
        [data.dam_id, ownerId],
      );
      const dam = damQuery.rows[0];
      if (!dam) throw new ReproductionError("DAM_NOT_FOUND");
      const damEvents = await pgPopulationEvents(client, ownerId, "cattle", data.dam_id);
      const prior = await client.query<{ calving_date: string }>(
        `SELECT calving_date FROM calving_events WHERE owner_id = $1 AND dam_id = $2
         ORDER BY calving_date FOR UPDATE`,
        [ownerId, data.dam_id],
      );
      const rule = validateCalving(dam, data.calving_date, prior.rows.map((row) => row.calving_date), damEvents);
      if (rule) throw new ReproductionError(rule);
      if (data.calves.length < 1 || data.calves.length > 3) throw new ReproductionError("INVALID_RECORD");

      const calves = data.calves.map((calf, index) => {
        const calfId = crypto.randomUUID();
        const tag = calf.tag.trim() || `CALF-${calfId.slice(0, 8).toUpperCase()}`;
        const name = calf.name.trim() || `${dam.name} calf ${index + 1}`;
        return { id: calfId, tag, name, sex: calf.sex, outcome: calf.outcome };
      });
      const first = calves[0];
      await client.query(
        `INSERT INTO calving_events
         (id, owner_id, dam_id, dam_name, calf_id, calf_name, calf_sex, calf_ids, calving_date, calving_ease, notes, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          id, ownerId, data.dam_id, dam.name, first.id, first.name, first.sex,
          JSON.stringify(calves.map((calf) => calf.id)), data.calving_date, data.calving_ease,
          data.notes, data.created_at,
        ],
      );
      await client.query(
        "UPDATE livestock SET has_calved = 1, category = 'cow' WHERE id = $1 AND owner_id = $2",
        [data.dam_id, ownerId],
      );
      for (const calf of calves) {
        await client.query(
          `INSERT INTO livestock
           (id, owner_id, name, type, breed, age_years, date_added, category, tag_number, sex, dam_id, status, notes, date_of_birth, is_birth_date_estimated, has_calved)
           VALUES ($1, $2, $3, 'Cattle', '', 0, $4, 'calf', $5, $6, $7, $8, '', $4, 0, 0)`,
          [
            calf.id, ownerId, calf.name, data.calving_date, calf.tag, calf.sex, data.dam_id,
            calf.outcome === "stillborn" ? "deceased" : "active",
          ],
        );
        await insertPgReproductionEvent(client, {
          id: crypto.randomUUID(), ownerId, species: "cattle", targetId: calf.id,
          targetName: calf.name, eventType: "addition", date: data.calving_date,
          notes: `Birth from calving event ${id}`,
        });
        if (calf.outcome === "stillborn") {
          await insertPgReproductionEvent(client, {
            id: crypto.randomUUID(), ownerId, species: "cattle", targetId: calf.id,
            targetName: calf.name, eventType: "death", date: data.calving_date,
            notes: `Stillborn from calving event ${id}`,
          });
        }
      }
      return result(1);
    });
  },

  async deleteCalving(id, ownerId) {
    return withTransaction(async (client) => {
      const eventQuery = await client.query<{ dam_id: string; calving_date: string; calf_id: string; calf_ids: string }>(
        "SELECT dam_id, calving_date, calf_id, calf_ids FROM calving_events WHERE id = $1 AND owner_id = $2 FOR UPDATE",
        [id, ownerId],
      );
      const event = eventQuery.rows[0];
      if (!event) return result(0);
      const damQuery = await client.query<{ date_of_birth: string }>(
        "SELECT date_of_birth FROM livestock WHERE id = $1 AND owner_id = $2 FOR UPDATE",
        [event.dam_id, ownerId],
      );
      const milk = await client.query(
        `SELECT id FROM production WHERE owner_id = $1 AND target_id = $2 AND type = 'milk' AND date >= $3 LIMIT 1`,
        [ownerId, event.dam_id, event.calving_date],
      );
      if (milk.rows.length > 0) throw new ReproductionError("CALVING_HAS_MILK");

      const calfIds = calvingCalfIds(event.calf_ids, event.calf_id);
      const dependencies: string[] = [];
      for (const calfId of calfIds) {
        const calfQuery = await client.query<{ id: string; name: string; tag_number: string }>(
          "SELECT id, name, tag_number FROM livestock WHERE id = $1 AND owner_id = $2 FOR UPDATE",
          [calfId, ownerId],
        );
        const calf = calfQuery.rows[0];
        const calfName = calf?.name || calfId;
        const birthNote = `Birth from calving event ${id}`;
        const stillbornNote = `Stillborn from calving event ${id}`;
        const production = await client.query<{ id: string }>(
          "SELECT id FROM production WHERE owner_id = $1 AND target_id = $2",
          [ownerId, calfId],
        );
        const feeding = calf
          ? await client.query<{ id: string }>(
            `SELECT id FROM feeding WHERE owner_id = $1
             AND LOWER(TRIM(group_name)) = ANY($2::text[])`,
            [ownerId, [calfId.toLowerCase(), calf.name.trim().toLowerCase(), calf.tag_number.trim().toLowerCase()]],
          )
          : { rows: [] as { id: string }[] };
        const vaccinations = await client.query<{ id: string }>(
          "SELECT id FROM vaccinations WHERE owner_id = $1 AND target_id = $2",
          [ownerId, calfId],
        );
        const population = await client.query<{ id: string }>(
          `SELECT id FROM population_events
           WHERE owner_id = $1 AND species = 'cattle' AND target_id = $2
             AND NOT ((event_type = 'addition' AND notes = $3) OR (event_type = 'death' AND notes = $4))`,
          [ownerId, calfId, birthNote, stillbornNote],
        );
        const calvings = await client.query<{ id: string }>(
          "SELECT id FROM calving_events WHERE owner_id = $1 AND dam_id = $2 AND id <> $3",
          [ownerId, calfId, id],
        );
        for (const row of production.rows) dependencies.push(`${calfName}: production record ${row.id}`);
        for (const row of feeding.rows) dependencies.push(`${calfName}: feeding record ${row.id}`);
        for (const row of vaccinations.rows) dependencies.push(`${calfName}: vaccination record ${row.id}`);
        for (const row of population.rows) dependencies.push(`${calfName}: population event ${row.id}`);
        for (const row of calvings.rows) dependencies.push(`${calfName}: calving event ${row.id}`);
      }
      if (dependencies.length > 0) throw new ReproductionError("CALVING_CALF_DEPENDENCIES", dependencies);

      for (const calfId of calfIds) {
        await client.query(
          `DELETE FROM population_events
           WHERE owner_id = $1 AND species = 'cattle' AND target_id = $2
             AND ((event_type = 'addition' AND notes = $3) OR (event_type = 'death' AND notes = $4))`,
          [ownerId, calfId, `Birth from calving event ${id}`, `Stillborn from calving event ${id}`],
        );
        await client.query("DELETE FROM livestock WHERE id = $1 AND owner_id = $2", [calfId, ownerId]);
      }
      const deleted = await client.query("DELETE FROM calving_events WHERE id = $1 AND owner_id = $2", [id, ownerId]);
      const remaining = await client.query<{ calving_date: string }>(
        `SELECT calving_date FROM calving_events
         WHERE owner_id = $1 AND dam_id = $2 AND calving_date <= $3
         ORDER BY calving_date DESC LIMIT 1`,
        [ownerId, event.dam_id, getNairobiToday()],
      );
      const dam = damQuery.rows[0];
      if (dam) {
        const hasCalved = remaining.rows.length > 0;
        const months = getCalendarMonthsBetween(String(dam.date_of_birth ?? ""), getNairobiToday());
        const category = hasCalved ? "cow" : months < 12 ? "calf" : "heifer";
        await client.query(
          "UPDATE livestock SET has_calved = $1, category = $2 WHERE id = $3 AND owner_id = $4",
          [hasCalved ? 1 : 0, category, event.dam_id, ownerId],
        );
      }
      return result(deleted.rowCount);
    });
  },

  async recordHarvest(id, ownerId, data: HarvestInput, idempotencyKey) {
    try {
      return await withTransaction(async (client) => {
        const target = await getPgHarvestTarget(client, ownerId, data);
        if (data.date < target.dateAdded.slice(0, 10)) throw new ReproductionError("HARVEST_BEFORE_TARGET");
        if (idempotencyKey) {
          const previous = await client.query<Record<string, unknown>>(
            "SELECT * FROM meat_production WHERE owner_id = $1 AND idempotency_key = $2 FOR UPDATE",
            [ownerId, idempotencyKey],
          );
          if (previous.rows[0]) {
            const row = previous.rows[0];
            const matches = row.target_id === data.target_id && row.target_name === data.target_name &&
              row.species === data.species && row.date === data.date &&
              Number(row.count_harvested) === data.count_harvested &&
              Number(row.total_weight_kg) === data.total_weight_kg &&
              Number(row.average_weight_kg) === data.average_weight_kg &&
              Number(row.selling_price_per_kg) === data.selling_price_per_kg &&
              Number(row.total_revenue) === data.total_revenue &&
              row.destination === data.destination && row.notes === data.notes &&
              Boolean(row.income_id) === Boolean(data.record_income);
            if (!matches) throw new ReproductionError("IDEMPOTENCY_KEY_CONFLICT");
            return { id: String(row.id), replayed: true };
          }
        }
        const events = await pgPopulationEvents(client, ownerId, data.species, data.target_id);
        const initialCount = pgHarvestInitialCount(data, target, events);
        if (data.species === "poultry" && target.currentCount !== populationAtDate(target.initialCount, events, getNairobiToday())) {
          throw new ReproductionError("POPULATION_SNAPSHOT_REQUIRES_BACKFILL");
        }
        const rule = validateHarvest({ initialCount, events, date: data.date, count: data.count_harvested });
        if (rule) throw new ReproductionError(rule);

        await client.query(
          `INSERT INTO meat_production
           (id, owner_id, target_id, target_name, species, date, count_harvested, total_weight_kg, average_weight_kg, selling_price_per_kg, total_revenue, destination, notes, event_id, idempotency_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, '', $14)`,
          [
            id, ownerId, data.target_id, data.target_name, data.species, data.date,
            data.count_harvested, data.total_weight_kg, data.average_weight_kg,
            data.selling_price_per_kg, data.total_revenue, data.destination, data.notes,
            idempotencyKey,
          ],
        );
        const eventId = crypto.randomUUID();
        const eventType = harvestEventType(data.destination);
        await client.query(
          `INSERT INTO population_events (id, owner_id, species, target_id, target_name, event_type, count, date, reason, notes)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'meat_harvest', $9)`,
          [eventId, ownerId, data.species, data.target_id, data.target_name, eventType, data.count_harvested, data.date, data.notes],
        );
        await client.query(
          `INSERT INTO event_audit_log (id, owner_id, event_id, action, changed_by, changed_at, before_state, after_state)
           VALUES ($1, $2, $3, 'create', $2, $4, '{}', $5)`,
          [crypto.randomUUID(), ownerId, eventId, new Date().toISOString(), JSON.stringify(data)],
        );
        await client.query("UPDATE meat_production SET event_id = $1 WHERE id = $2 AND owner_id = $3", [eventId, id, ownerId]);
        if (data.record_income && data.destination === "sold" && data.selling_price_per_kg > 0) {
          const incomeId = crypto.randomUUID();
          await client.query(
            `INSERT INTO income (id, owner_id, category, description, amount, date, quantity, unit)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'kg')`,
            [
              incomeId, ownerId,
              data.species === "poultry" ? "Poultry Meat Sales" : "Livestock Meat Sales",
              `${data.target_name} meat harvest`,
              data.total_revenue, data.date, data.total_weight_kg,
            ],
          );
          await client.query("UPDATE meat_production SET income_id = $1 WHERE id = $2 AND owner_id = $3", [incomeId, id, ownerId]);
        }
        await refreshPgHarvestSnapshot(client, ownerId, data, target.initialCount, target.damId, target.birthDate);
        return { id, replayed: false };
      });
    } catch (error) {
      if (idempotencyKey && typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
        throw new ReproductionError("IDEMPOTENCY_KEY_CONFLICT");
      }
      throw error;
    }
  },

  async updateHarvest(id, ownerId, data) {
    return withTransaction(async (client) => {
      const currentQuery = await client.query<Record<string, unknown>>(
        "SELECT * FROM meat_production WHERE id = $1 AND owner_id = $2 FOR UPDATE",
        [id, ownerId],
      );
      const current = currentQuery.rows[0];
      if (!current) return result(0);
      if (current.target_id !== data.target_id || current.species !== data.species) throw new ReproductionError("INVALID_RECORD");
      const target = await getPgHarvestTarget(client, ownerId, data);
      if (data.date < target.dateAdded.slice(0, 10)) throw new ReproductionError("HARVEST_BEFORE_TARGET");
      const previousEventId = String(current.event_id ?? "");
      const allEvents = await pgPopulationEvents(client, ownerId, data.species, data.target_id);
      const previousEvents = allEvents.filter((event) => event.id !== previousEventId);
      const initialCount = pgHarvestInitialCount(data, target, previousEvents);
      const rule = validateHarvest({ initialCount, events: previousEvents, date: data.date, count: data.count_harvested, eventId: previousEventId });
      if (rule) throw new ReproductionError(rule);

      const eventId = previousEventId || crypto.randomUUID();
      const eventType = harvestEventType(data.destination);
      const proposed = [...previousEvents, { id: eventId, event_type: eventType, count: data.count_harvested, date: data.date }];
      const existingEvent = previousEventId
        ? await client.query("SELECT id FROM population_events WHERE id = $1 AND owner_id = $2 FOR UPDATE", [previousEventId, ownerId])
        : { rowCount: 0 };
      if (existingEvent.rowCount) {
        await client.query(
          `UPDATE population_events SET target_name = $1, event_type = $2, count = $3, date = $4, notes = $5
           WHERE id = $6 AND owner_id = $7`,
          [data.target_name, eventType, data.count_harvested, data.date, data.notes, eventId, ownerId],
        );
      } else {
        await client.query(
          `INSERT INTO population_events (id, owner_id, species, target_id, target_name, event_type, count, date, reason, notes)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'meat_harvest', $9)`,
          [eventId, ownerId, data.species, data.target_id, data.target_name, eventType, data.count_harvested, data.date, data.notes],
        );
      }
      const updated = await client.query(
        `UPDATE meat_production
         SET target_name = $1, date = $2, count_harvested = $3, total_weight_kg = $4, average_weight_kg = $5,
             selling_price_per_kg = $6, total_revenue = $7, destination = $8, notes = $9, event_id = $10
         WHERE id = $11 AND owner_id = $12`,
        [
          data.target_name, data.date, data.count_harvested, data.total_weight_kg, data.average_weight_kg,
          data.selling_price_per_kg, data.total_revenue, data.destination, data.notes, eventId, id, ownerId,
        ],
      );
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
          await client.query(
            `UPDATE income SET category = $1, description = $2, amount = $3, date = $4, quantity = $5, unit = 'kg'
             WHERE id = $6 AND owner_id = $7`,
            [...incomeValues, incomeId, ownerId],
          );
        } else {
          const newIncomeId = crypto.randomUUID();
          await client.query(
            `INSERT INTO income (id, owner_id, category, description, amount, date, quantity, unit)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'kg')`,
            [newIncomeId, ownerId, ...incomeValues],
          );
          await client.query("UPDATE meat_production SET income_id = $1 WHERE id = $2 AND owner_id = $3", [newIncomeId, id, ownerId]);
        }
      } else if (incomeId) {
        await client.query("DELETE FROM income WHERE id = $1 AND owner_id = $2", [incomeId, ownerId]);
        await client.query("UPDATE meat_production SET income_id = '' WHERE id = $1 AND owner_id = $2", [id, ownerId]);
      }
      await client.query(
        `INSERT INTO event_audit_log (id, owner_id, event_id, action, changed_by, changed_at, before_state, after_state)
         VALUES ($1, $2, $3, $4, $2, $5, $6, $7)`,
        [crypto.randomUUID(), ownerId, eventId, existingEvent.rowCount ? "update" : "create", new Date().toISOString(), JSON.stringify(current), JSON.stringify(data)],
      );
      await refreshPgHarvestSnapshot(client, ownerId, data, target.initialCount, target.damId, target.birthDate);
      return result(updated.rowCount);
    });
  },

  async deleteHarvest(id, ownerId) {
    return withTransaction(async (client) => {
      const currentQuery = await client.query<Record<string, unknown>>(
        "SELECT * FROM meat_production WHERE id = $1 AND owner_id = $2 FOR UPDATE",
        [id, ownerId],
      );
      const current = currentQuery.rows[0];
      if (!current) return result(0);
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
      const target = await getPgHarvestTarget(client, ownerId, data);
      const eventId = String(current.event_id ?? "");
      if (current.income_id) {
        await client.query("DELETE FROM income WHERE id = $1 AND owner_id = $2", [String(current.income_id), ownerId]);
      }
      if (eventId) {
        await client.query("DELETE FROM population_events WHERE id = $1 AND owner_id = $2", [eventId, ownerId]);
        await client.query(
          `INSERT INTO event_audit_log (id, owner_id, event_id, action, changed_by, changed_at, before_state, after_state)
           VALUES ($1, $2, $3, 'delete', $2, $4, $5, '{}')`,
          [crypto.randomUUID(), ownerId, eventId, new Date().toISOString(), JSON.stringify(current)],
        );
      }
      const deleted = await client.query("DELETE FROM meat_production WHERE id = $1 AND owner_id = $2", [id, ownerId]);
      await refreshPgHarvestSnapshot(client, ownerId, data, target.initialCount, target.damId, target.birthDate);
      return result(deleted.rowCount);
    });
  },
};
