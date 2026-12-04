import * as db from "./database.js";
import type {
  AdminUserRow,
  FarmStore,
  FarmRow,
  RecordRow,
  ResourceName,
  RecordValues,
  StoreResult,
} from "./store.js";

function result(value: { changes: number }): StoreResult {
  return { changes: value.changes };
}

export const sqliteStore: FarmStore = {
  async executeInTransaction<T>(callback: (client: any) => Promise<T>): Promise<T> {
    throw new Error("SQLite transactions not implemented for this store. Use PostgreSQL.");
  },

  async findUserByEmail(email) {
    return db.findUserByEmail(email);
  },

  async findUserById(id) {
    return db.findUserById(id);
  },

  async createUser(id, name, email, passwordHash, role = "farmer") {
    return result(db.createUser(id, name, email, passwordHash, role));
  },

  async incrementTokenVersion(id) {
    return result(db.incrementTokenVersion(id));
  },

  async setUserPassword(id, passwordHash) {
    return result(db.setUserPassword(id, passwordHash));
  },

  async setUserRole(id, role) {
    return result(db.setUserRole(id, role));
  },

  async countAdmins() {
    return db.countAdmins();
  },

  async getAllUsers(): Promise<AdminUserRow[]> {
    return db.getAllUsers();
  },

  async adminUpdateUser(id, name, email, role) {
    return result(db.adminUpdateUser(id, name, email, role));
  },

  async adminDeleteUser(id) {
    return result(db.adminDeleteUser(id));
  },

  async createFarm(id, ownerId, farmName, location, phone) {
    return result(db.createFarm(id, ownerId, farmName, location, phone));
  },

  async findFarmByOwnerId(ownerId): Promise<FarmRow | undefined> {
    return db.findFarmByOwnerId(ownerId);
  },

  async listRecords(resource: ResourceName, ownerId: string): Promise<RecordRow[]> {
    return db.listRecords(resource, ownerId);
  },

  async listRecordsForPeriod(resource, ownerId, from, to): Promise<RecordRow[]> {
    return db.listRecordsForPeriod(resource, ownerId, from, to);
  },

  async createRecord(resource, id, ownerId, values: RecordValues) {
    return result(db.createRecord(resource, id, ownerId, values));
  },

  async updateRecord(resource, id, ownerId, values: RecordValues) {
    return result(db.updateRecord(resource, id, ownerId, values));
  },

  async deleteRecord(resource, id, ownerId) {
    return result(db.deleteRecord(resource, id, ownerId));
  },

  async listPopulationEvents(ownerId, species, targetId, from, to) {
    return db.listPopulationEvents(ownerId, species, targetId, from, to);
  },

  async createPopulationEvent(id, ownerId, data, options) {
    return db.createPopulationEvent(id, ownerId, data, options);
  },

  async deletePopulationEvent(id, ownerId, action = "delete") {
    return result(db.deletePopulationEvent(id, ownerId, action));
  },

  async recordCalving(id, ownerId, data) {
    return result(db.recordCalving(id, ownerId, data));
  },

  async confirmLivestockCalvings(ownerId, changedBy, confirmations) {
    return result(db.confirmLivestockCalvings(ownerId, changedBy, confirmations));
  },

  async deleteCalving(id, ownerId) {
    return result(db.deleteCalving(id, ownerId));
  },

  async recordHarvest(id, ownerId, data, idempotencyKey) {
    return db.recordHarvest(id, ownerId, data, idempotencyKey);
  },

  async updateHarvest(id, ownerId, data) {
    return result(db.updateHarvest(id, ownerId, data));
  },

  async deleteHarvest(id, ownerId) {
    return result(db.deleteHarvest(id, ownerId));
  },
};
