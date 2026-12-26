// Every visitor gets a private practice club, so judges never trip over each other's data.
import { Rule, one, q, tx, type Tx } from './db.ts'
import { codeOf, offer, scan } from './custody.ts'
import { book } from './bookings.ts'
import { logEvent, newCode } from './log.ts'

const PEOPLE = [
  { name: 'Asha', role: 'member', about: 'Has the camera and wants to pass it on' },
  { name: 'Bala', role: 'member', about: 'Is about to receive it' },
  { name: 'Chitra', role: 'member', about: 'Is waiting for a projector that is late' },
  { name: 'Dev', role: 'manager', about: 'Manages the club store' },
  { name: 'Esha', role: 'manager', about: 'Second manager, settles disputes' },
] as const
export const ABOUT: Record<string, string> = Object.fromEntries(PEOPLE.map((p) => [p.name, p.about]))

export async function createDemo(ip: string): Promise<{ code: string; asha: string }> {
  await cleanUp()
  return tx(async (c) => {
    await c.query('select pg_advisory_xact_lock(hashtextextended($1, 2))', [ip])
    const { n } = (await one(c, "select count(*)::int as n from clubs where demo_ip_hash = $1 and created_at > now() - interval '1 hour'", [ip]))!
    if (n >= 20) throw new Rule('Many practice clubs were started from this network. Try again in an hour.')
    const code = newCode(10)
    const club = (await one(c, "insert into clubs (name, invite_code, is_demo, demo_ip_hash, created_at) values ('Frame One Photo Club', $1, true, $2, now()) returning id", [code, ip]))!.id
    const id: Record<string, string> = {}
    for (const p of PEOPLE) {
      id[p.name] = (await one(c, 'insert into users (name) values ($1) returning id', [p.name]))!.id
      await c.query('insert into members (club_id, user_id, role) values ($1,$2,$3)', [club, id[p.name], p.role])
    }
    await seed(c, club, id)
    return { code, asha: id.Asha }
  })
}

async function seed(c: Tx, club: string, id: Record<string, string>) {
  // turns: [holder, started hours ago]; the last one is still open, due in `due` hours
  const item = async (name: string, parts: string[], turns: [string | null, number][], due?: number) => {
    const row = (await one(c, 'insert into items (club_id, name, parts, sticker) values ($1,$2,$3,$4) returning id', [club, name, parts, newCode(8)]))!
    const custody: string[] = []
    for (const [i, [who, ago]] of turns.entries()) {
      const next = turns[i + 1]?.[1]
      const t = await one(c,
        `insert into custody (item_id, holder_id, how, started_at, ended_at, due_at) values
         ($1,$2,$3, now() - make_interval(hours => $4), now() - make_interval(hours => $5), now() + make_interval(hours => $6)) returning id`,
        [row.id, who && id[who], i ? 'signed' : 'added', ago, next ?? null, who && next === undefined ? due ?? 24 : null])
      custody.push(t!.id)
      await c.query("insert into events (club_id, item_id, actor_id, subject_id, kind, at) values ($1,$2,$3,$4,$5, now() - make_interval(hours => $6))",
        [club, row.id, who ? id[who] : id.Dev, who && id[who], i ? 'moved_signed' : 'added', ago])
    }
    return { id: row.id as string, custody }
  }
  await item('Canon R50 camera kit', ['Camera body', '18-45 mm lens', 'Lens cap', 'Battery', 'Charger', '64 GB card'], [[null, 240], ['Chitra', 72], ['Asha', 20]], 5)
  const projector = await item('Epson projector', ['Projector', 'HDMI cable', 'Remote'], [[null, 200], ['Bala', 60]], -3)
  await c.query("insert into bookings (item_id, user_id, during) values ($1,$2, tstzrange(now() + interval '2 hours', now() + interval '6 hours'))", [projector.id, id.Chitra])
  await item('Rode wireless mic', ['Transmitter', 'Receiver', 'USB-C cable'], [[null, 300]])
  const tripod = await item('Manfrotto tripod', ['Tripod', 'Quick-release plate'], [[null, 400], ['Bala', 100], [null, 50]])
  await c.query("insert into issues (item_id, kind, part, custody_id, reported_by, created_at) values ($1,'missing_part','Quick-release plate',$2,$3, now() - interval '50 hours')", [tripod.id, tripod.custody[1], id.Dev])
  const gimbal = await item('DJI phone gimbal', ['Gimbal', 'Charging cable'], [[null, 350], ['Chitra', 90]], 30)
  await c.query("insert into claims (item_id, custody_id, from_user, to_user, filed_by, happened_at, note, created_at) values ($1,$2,$3,$4,$3, now() - interval '30 hours', 'Gave it to Bala after the fest shoot', now() - interval '26 hours')",
    [gimbal.id, gimbal.custody[1], id.Chitra, id.Bala])
  await c.query("insert into events (club_id, item_id, actor_id, subject_id, kind, note, at) values ($1,$2,$3,$4,'claimed_gave','Gave it to Bala after the fest shoot', now() - interval '26 hours')", [club, gimbal.id, id.Chitra, id.Bala])
  await item('Arduino workshop box', ['10 boards', '10 USB cables', 'Sensor pouch'], [[null, 120]])
}

/** Practice clubs last two days. */
export const cleanUp = () => tx(async (c) => {
  const old = await c.query("select id from clubs where is_demo and created_at < now() - interval '2 days' for update skip locked limit 20")
  if (!old.rowCount) return
  const ids = old.rows.map((r) => r.id)
  const people = await c.query('select user_id from members where club_id = any($1)', [ids])
  await c.query('delete from clubs where id = any($1)', [ids])
  await c.query('delete from users where email is null and id = any($1)', [people.rows.map((r) => r.user_id)])
})

export async function demoPeople(code: string) {
  return q<{ id: string; name: string; role: string; club_id: string }>(
    `select u.id, u.name, m.role, m.club_id from clubs c join members m on m.club_id = c.id join users u on u.id = m.user_id
     where c.invite_code = $1 and c.is_demo and u.email is null order by u.name`, [String(code).toUpperCase()])
}

export type RaceResult = { name: string; won: boolean; message: string }

/** Fires genuinely simultaneous requests through the same functions the app uses. */
export async function runRace(userId: string, clubId: string, kind: 'scan' | 'book'): Promise<RaceResult[]> {
  const people = await q<{ id: string; name: string }>(
    `select u.id, u.name from clubs c join members m on m.club_id = c.id join users u on u.id = m.user_id
     where c.id = $1 and c.is_demo and m.active and exists (select from members x where x.club_id = c.id and x.user_id = $2 and x.active) order by u.name`, [clubId, userId])
  if (people.length < 4) throw new Rule('The race only runs in a practice club.')
  const [giver, ...runners] = people
  const itemId = await tx(async (c) => {
    const row = (await one(c, "insert into items (club_id, name, sticker) values ($1,'Race camera',$2) returning id", [clubId, newCode(8)]))!
    await c.query("insert into custody (item_id, holder_id, how, due_at) values ($1,$2,'added', now() + interval '1 day')", [row.id, kind === 'scan' ? giver.id : null])
    await logEvent(c, { club: clubId, item: row.id, actor: null, kind: 'added' })
    return row.id as string
  })
  try {
    const code = kind === 'scan' ? await codeOf(await offer(giver.id, itemId, false)) : ''
    const [from, to] = [new Date(Date.now() + 20 * 86_400_000), new Date(Date.now() + 20 * 86_400_000 + 7_200_000)]
    const done = await Promise.allSettled(runners.map((p) => (kind === 'scan' ? scan(p.id, code) : book(p.id, itemId, from, to))))
    return done.map((r, i) => ({
      name: runners[i].name, won: r.status === 'fulfilled',
      message: r.status === 'fulfilled' ? (kind === 'scan' ? 'Got it, and can inspect the camera' : 'Got the slot')
        : r.reason instanceof Rule ? r.reason.message : 'Something else went wrong',
    }))
  } finally {
    await q("update items set status = 'retired' where id = $1", [itemId])
    await q("update bookings set status = 'cancelled' where item_id = $1", [itemId])
  }
}
