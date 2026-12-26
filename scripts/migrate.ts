// Creates the schema if the database is empty. Usage: DATABASE_URL=... npm run migrate
import { readFileSync } from 'node:fs'
import pg from 'pg'

export async function migrate(url: string) {
  const db = new pg.Client({ connectionString: url })
  await db.connect()
  try {
    const { rows } = await db.query("select to_regclass('public.clubs') as t")
    if (rows[0].t) return 'schema already there'
    const sql = readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8')
    await db.query(`begin; ${sql}; commit;`)
    return 'schema created'
  } finally {
    await db.end()
  }
}

if (import.meta.main) {
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL first')
  console.log(await migrate(process.env.DATABASE_URL))
}
