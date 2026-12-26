import pg from 'pg'

// One pool per server process; survives hot reload in development.
const g = globalThis as { __pool?: pg.Pool }
export const pool = () => {
  if (!g.__pool) {
    g.__pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      max: Number(process.env.DB_POOL ?? 5),
      connectionTimeoutMillis: 10_000,
    })
    // Without this, a dropped idle connection would take the whole server down.
    g.__pool.on('error', (e) => console.error('idle database connection lost', e.message))
  }
  return g.__pool
}

export type Tx = pg.PoolClient

/** A rule of the app was hit. The message is written for the person using it. */
export class Rule extends Error {}

export async function q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await pool().query(sql, params)).rows
}

// Last line of defence: if two requests get past the checks, the database refuses one of them.
const CONSTRAINTS: Record<string, string> = {
  no_double_booking: 'Someone already has part of that time. Pick another slot.',
  one_holder_at_a_time: 'This item just changed hands. Refresh to see who has it.',
  one_accept_per_turn: 'This item just changed hands. Refresh to see who has it.',
  one_open_handover: 'A handover for this item is already open.',
  one_holder_claim: 'There is already an open report about this item.',
  one_receiver_claim: 'You already told us you have this item.',
}

export async function tx<T>(fn: (c: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const c = await pool().connect()
    let broken: Error | undefined
    try {
      await c.query('begin')
      const out = await fn(c)
      await c.query('commit')
      return out
    } catch (e: any) {
      await c.query('rollback').catch((err) => { broken = err })
      if ((e.code === '40P01' || e.code === '40001') && attempt < 3) continue // deadlock: safe to retry
      if (e.constraint in CONSTRAINTS) throw new Rule(CONSTRAINTS[e.constraint])
      throw e
    } finally {
      c.release(broken)
    }
  }
}

export async function one<T = any>(c: Tx, sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await c.query(sql, params)).rows[0]
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
export const isId = (s: unknown): s is string => typeof s === 'string' && UUID.test(s)

/** Trims free text from a form and enforces its length. */
export function text(value: unknown, label: string, max = 300, required = true): string | null {
  const s = typeof value === 'string' ? value.trim() : ''
  if (!s && required) throw new Rule(`${label} is needed.`)
  if (s.length > max) throw new Rule(`${label} is too long. Keep it under ${max} characters.`)
  return s || null
}
