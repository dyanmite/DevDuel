import { randomInt } from 'node:crypto'
import type { Tx } from './db.ts'

// No 0/O, 1/I/L: codes get read aloud and typed.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
export const newCode = (length: number) =>
  Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')

export const when = (d: Date | string) =>
  new Date(d).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
  })

export async function logEvent(
  c: Tx,
  e: { club: string; item?: string | null; actor: string | null; subject?: string | null; kind: string; note?: string | null },
) {
  await c.query(
    'insert into events (club_id, item_id, actor_id, subject_id, kind, note) values ($1,$2,$3,$4,$5,$6)',
    [e.club, e.item ?? null, e.actor, e.subject ?? null, e.kind, e.note ?? null],
  )
}

/** Writes to the inbox inside the caller's transaction. Push goes out later, after commit. */
export async function notify(
  c: Tx,
  n: { to: string | null; club: string; item?: string | null; body: string; link: string; dedupe?: string },
) {
  if (!n.to) return
  await c.query(
    `insert into notices (user_id, club_id, item_id, body, link, dedupe) values ($1,$2,$3,$4,$5,$6)
     on conflict (dedupe) do nothing`,
    [n.to, n.club, n.item ?? null, n.body, n.link, n.dedupe ?? null],
  )
}

export async function notifyManagers(c: Tx, n: Omit<Parameters<typeof notify>[1], 'to'>, except: (string | null)[] = []) {
  const { rows } = await c.query("select user_id from members where club_id = $1 and role = 'manager' and active", [n.club])
  for (const m of rows)
    if (!except.includes(m.user_id)) await notify(c, { ...n, to: m.user_id, dedupe: n.dedupe && `${n.dedupe}:${m.user_id}` })
}
