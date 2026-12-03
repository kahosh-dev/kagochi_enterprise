const LOCAL_POSTGRES_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function getTestDatabaseUrl(value: string | undefined): string | null {
  const rawUrl = value?.trim();
  if (!rawUrl) return null;

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("TEST_DATABASE_URL must be a valid PostgreSQL URL.");
  }

  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new Error("TEST_DATABASE_URL must use the PostgreSQL protocol.");
  }

  let databaseName: string;
  try {
    databaseName = decodeURIComponent(url.pathname.slice(1));
  } catch {
    throw new Error("TEST_DATABASE_URL must contain a valid database name.");
  }
  if (!databaseName.toLowerCase().includes("test")) {
    throw new Error("TEST_DATABASE_URL database name must contain 'test'.");
  }

  if (!LOCAL_POSTGRES_HOSTS.has(url.hostname.toLowerCase())) {
    throw new Error("TEST_DATABASE_URL must use a local host; remote database hosts are refused.");
  }

  return rawUrl;
}
