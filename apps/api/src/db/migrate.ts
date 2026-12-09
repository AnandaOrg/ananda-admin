import 'dotenv/config';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';

/**
 * Applies migrations. Several API containers can start at once (Vercel), so they take turns: each holds
 * a Postgres advisory lock while migrating, and the next one waits, then finds nothing left to apply.
 */
async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const lock = await pool.connect();
  try {
    await lock.query("select pg_advisory_lock(hashtext('ananda:migrate'))");
    await migrate(drizzle(pool), { migrationsFolder: './drizzle' });
  } finally {
    await lock.query("select pg_advisory_unlock(hashtext('ananda:migrate'))").catch(() => undefined);
    lock.release();
    await pool.end();
  }
  console.log('Migrations applied');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
