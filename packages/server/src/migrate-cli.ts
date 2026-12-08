import { createSql } from "./db.js";
import { migrate, migrateDown } from "./migrate.js";

const url = process.env["DATABASE_URL"];
if (!url) throw new Error("DATABASE_URL is required");
const sql = createSql(url, { max: 1 });
try {
  if (process.argv.includes("--down")) {
    console.log(`reverted: ${(await migrateDown(sql)) ?? "nothing"}`);
  } else {
    const applied = await migrate(sql);
    console.log(applied.length ? `applied: ${applied.join(", ")}` : "database is up to date");
  }
} finally {
  await sql.end({ timeout: 5 });
}
