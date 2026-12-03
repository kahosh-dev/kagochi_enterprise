import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getTestDatabaseUrl } from "../src/postgresTestConfig.js";

describe("PostgreSQL test database safety", () => {
  it("skips configuration when TEST_DATABASE_URL is absent", () => {
    assert.equal(getTestDatabaseUrl(undefined), null);
  });

  it("accepts a local database with test in its name", () => {
    assert.equal(
      getTestDatabaseUrl("postgres://test_user:test_password@localhost:5432/kagochi_test"),
      "postgres://test_user:test_password@localhost:5432/kagochi_test",
    );
  });

  it("rejects database names without test", () => {
    assert.throws(
      () => getTestDatabaseUrl("postgres://test_user:test_password@localhost:5432/kagochi"),
      /database name must contain 'test'/,
    );
  });

  it("refuses remote hosts regardless of database name", () => {
    assert.throws(
      () => getTestDatabaseUrl("postgres://test_user:test_password@prod.example.com:5432/kagochi_test"),
      /must use a local host/,
    );
  });

  it("does not include invalid URL values in errors", () => {
    const invalidUrl = "postgres://user:private-password@localhost/not a url";
    assert.throws(
      () => getTestDatabaseUrl(invalidUrl),
      (error: unknown) => error instanceof Error && !error.message.includes("private-password"),
    );
  });

  it("does not fall back to DATABASE_URL in test mode", async () => {
    const previousTestUrl = process.env.TEST_DATABASE_URL;
    const previousTestMode = process.env.KAGOCHI_POSTGRES_TEST_MODE;
    delete process.env.TEST_DATABASE_URL;
    process.env.KAGOCHI_POSTGRES_TEST_MODE = "1";
    try {
      const { postgresPool } = await import("../src/postgres.js");
      assert.equal(postgresPool, null);
    } finally {
      if (previousTestUrl === undefined) delete process.env.TEST_DATABASE_URL;
      else process.env.TEST_DATABASE_URL = previousTestUrl;
      if (previousTestMode === undefined) delete process.env.KAGOCHI_POSTGRES_TEST_MODE;
      else process.env.KAGOCHI_POSTGRES_TEST_MODE = previousTestMode;
    }
  });
});
