import postgres from "postgres";

export type Sql = postgres.Sql;
/** A connection inside a transaction. Repository functions take either. */
export type Tx = postgres.TransactionSql | postgres.Sql;

export function createSql(url: string, opts: { max?: number } = {}): Sql {
  // Neon adds channel_binding, which the driver would forward as a server setting.
  const clean = new URL(url);
  clean.searchParams.delete("channel_binding");
  return postgres(clean.toString(), {
    max: opts.max ?? 5,
    idle_timeout: 30,
    connect_timeout: 10,
    // Every statement gets a deadline; a stuck query fails instead of hanging a request.
    connection: { statement_timeout: 10_000 },
    onnotice: () => {},
    transform: postgres.camel,
  });
}

/** Runs fn in one transaction: the unit of work for every use case. */
export async function inTx<T>(sql: Sql, fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  return (await sql.begin(fn)) as T;
}
