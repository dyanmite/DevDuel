// Creates the schema if the database is empty, then applies later changes. Usage: DATABASE_URL=... npm run migrate
import { readFileSync } from 'node:fs'
import pg from 'pg'

export async function migrate(url: string) {
  const db = new pg.Client({ connectionString: url })
  await db.connect()
  try {
    const { rows } = await db.query("select to_regclass('public.clubs') as t")
    const sql = (name: string) => readFileSync(new URL(`../db/${name}.sql`, import.meta.url), 'utf8')
    if (!rows[0].t) await db.query(`begin; ${sql('schema')}; commit;`)
    for (const change of sql('changes').split(/;$/m).filter((s) => s.trim()))
      await db.query(`begin; set local lock_timeout = '3s'; ${change}; commit;`)
    return rows[0].t ? 'schema up to date' : 'schema created'
  } finally {
    await db.end()
  }
}

if (import.meta.main) {
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL first')
  console.log(await migrate(process.env.DATABASE_URL))
}
