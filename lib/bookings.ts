import { Rule, isId, one, text, tx } from './db.ts'
import { lockItem } from './custody.ts'
import { logEvent, notify, when } from './log.ts'

const MAX_ACTIVE = 3
const MAX_DAYS = 3
const MAX_NO_SHOWS = 3
const HOUR = 3_600_000

/** A booking is a right to collect. It never says who has the item; custody does. */
export const book = (userId: string, itemId: string, from: Date, to: Date) => tx(async (c) => {
  // One booking request per person at a time, so booking many items at once cannot slip past the limit.
  await c.query('select pg_advisory_xact_lock(hashtextextended($1, 1))', [userId])
  const { item } = await lockItem(c, userId, itemId)
  if (item.status !== 'active') throw new Rule('This item cannot be booked right now.')
  const [start, end, now] = [from.getTime(), to.getTime(), Date.now()]
  if (Number.isNaN(start) || Number.isNaN(end)) throw new Rule('Choose a start and an end time.')
  if (start < now - 5 * 60_000) throw new Rule('The start time has already passed.')
  if (end - start < HOUR / 2) throw new Rule('Book at least 30 minutes.')
  if (end - start > MAX_DAYS * 24 * HOUR) throw new Rule(`Bookings can be up to ${MAX_DAYS} days long.`)
  if (start > now + 30 * 24 * HOUR) throw new Rule('You can book up to 30 days ahead.')

  const mine = (await one(c,
    `select
       (select count(*)::int from bookings b join items i on i.id = b.item_id
         where b.user_id = $1 and i.club_id = $2 and b.status = 'booked' and upper(b.during) > now()) as active,
       (select count(*)::int from bookings b join items i on i.id = b.item_id
         where b.user_id = $1 and i.club_id = $2 and b.status = 'no_show' and lower(b.during) > now() - interval '30 days') as no_shows,
       (select min(i.name) from custody t join items i on i.id = t.item_id
         where t.holder_id = $1 and i.club_id = $2 and t.ended_at is null and t.due_at < now() and i.status = 'active'
           and not exists (select from claims k where k.custody_id = t.id and k.status in ('open','denied') and k.filed_by = k.from_user)) as overdue`,
    [userId, item.club_id]))!
  if (mine.overdue) throw new Rule(`The ${mine.overdue} is overdue. Return it or hand it over before booking anything else.`)
  if (mine.active >= MAX_ACTIVE) throw new Rule(`You already have ${MAX_ACTIVE} bookings. Cancel one to make another.`)
  if (mine.no_shows >= MAX_NO_SHOWS) throw new Rule(`You missed ${MAX_NO_SHOWS} bookings in the last 30 days, so booking is paused. A manager can excuse one.`)

  const clash = await one(c,
    `select u.name, lower(b.during) as s, upper(b.during) as e from bookings b join users u on u.id = b.user_id
     where b.item_id = $1 and b.status in ('booked','collected') and b.during && tstzrange($2,$3) order by b.during limit 1`,
    [itemId, from, to])
  if (clash) throw new Rule(`${clash.name} has it from ${when(clash.s)} to ${when(clash.e)}. Pick another time.`)
  const row = await one(c, 'insert into bookings (item_id, user_id, during) values ($1,$2,tstzrange($3,$4)) returning id', [itemId, userId, from, to])
  await logEvent(c, { club: item.club_id, item: item.id, actor: userId, kind: 'booked', note: `${when(from)} to ${when(to)}` })
  return row!.id as string
})

async function lockBooking(c: Parameters<Parameters<typeof tx>[0]>[0], userId: string, id: string) {
  const ref = isId(id) && (await one(c, 'select item_id from bookings where id = $1', [id]))
  if (!ref) throw new Rule('That booking does not exist.')
  const locked = await lockItem(c, userId, ref.item_id)
  return { ...locked, b: (await one(c, 'select *, lower(during) as starts from bookings where id = $1 for update', [id]))! }
}

export const cancelBooking = (userId: string, id: string, why: string) => tx(async (c) => {
  const { item, isManager, b } = await lockBooking(c, userId, id)
  const mine = b.user_id === userId
  if (!mine && !isManager) throw new Rule('Only the person who booked or a manager can cancel this.')
  if (b.status === 'cancelled') return
  if (b.status !== 'booked') throw new Rule('This booking can no longer be cancelled.')
  const reason = text(why, 'A reason', 300, !mine)
  await c.query("update bookings set status = 'cancelled' where id = $1", [id])
  await logEvent(c, { club: item.club_id, item: item.id, actor: userId, subject: b.user_id, kind: 'booking_cancelled', note: reason })
  if (!mine) await notify(c, { to: b.user_id, club: item.club_id, item: item.id, link: `/i/${item.sticker}`, body: `A manager cancelled your booking of the ${item.name} for ${when(b.starts)}. Reason: ${reason}` })
})

/** For when the store was shut, or life happened. */
export const excuseNoShow = (userId: string, id: string) => tx(async (c) => {
  const { item, isManager, b } = await lockBooking(c, userId, id)
  if (!isManager || b.user_id === userId) throw new Rule('Another manager has to excuse this.')
  if (b.status !== 'no_show') return
  await c.query("update bookings set status = 'unavailable' where id = $1", [id])
  await logEvent(c, { club: item.club_id, item: item.id, actor: userId, subject: b.user_id, kind: 'no_show_excused' })
})
