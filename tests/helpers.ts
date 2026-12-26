// Each test file gets its own Postgres and an empty database, so files can run side by side.
import assert from 'node:assert/strict'
import { startPg } from '../scripts/pg.ts'
import { Rule, pool, q } from '../lib/db.ts'
import { offer, codeOf, scan, accept } from '../lib/custody.ts'

export async function database(port: number) {
  const server = await startPg(`.pgdata-test-${port}`, port, true)
  process.env.DATABASE_URL = server.url
  process.env.DB_POOL = '20'
  return async () => {
    await pool().end()
    await server.stop()
  }
}

let n = 0
export async function world() {
  const id = ++n
  const [club] = await q('insert into clubs (name, invite_code) values ($1,$2) returning id', [`Club ${id}`, `INVITE${id}`])
  const person = async (name: string, role = 'member') => {
    const [u] = await q('insert into users (name, email) values ($1,$2) returning id', [name, `${name}${id}@test.ac.in`.toLowerCase()])
    await q('insert into members (club_id, user_id, role) values ($1,$2,$3)', [club.id, u.id, role])
    return u.id as string
  }
  const item = async (holder: string | null = null, parts: string[] = ['Body', 'Lens cap'], hoursAgo = 5) => {
    const [i] = await q("insert into items (club_id, name, sticker, parts) values ($1,'Camera',$2,$3) returning id", [club.id, `S${id}-${++n}`, parts])
    await q("insert into custody (item_id, holder_id, how, started_at, due_at) values ($1,$2,'added', now() - make_interval(hours => $3), case when $2::uuid is null then null else now() + interval '1 day' end)", [i.id, holder, hoursAgo])
    return i.id as string
  }
  return {
    club: club.id as string, person, item,
    asha: await person('Asha'), bala: await person('Bala'), chitra: await person('Chitra'),
    dev: await person('Dev', 'manager'), esha: await person('Esha', 'manager'),
  }
}

export const good = { condition: 'good' as const, missing: [] as string[] }
export const holder = async (item: string) => (await q('select holder_id from custody where item_id = $1 and ended_at is null', [item]))[0].holder_id
export const open = async (from: string, item: string, toStore = false) => {
  const id = await offer(from, item, toStore)
  return { id, code: await codeOf(id) }
}
export const pass = async (from: string, to: string, item: string, seen = good, toStore = false) => {
  const h = await open(from, item, toStore)
  await scan(to, h.code)
  await accept(to, h.id, seen)
}
export const refuses = (p: Promise<unknown>, message: RegExp) =>
  assert.rejects(p, (e: Error) => (assert.ok(e instanceof Rule, `expected a Rule, got: ${e.stack}`), assert.match(e.message, message), true))
export const hours = (h: number) => new Date(Date.now() + h * 3_600_000)
