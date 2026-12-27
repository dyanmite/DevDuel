// Time-based rules. Runs when anyone opens a club page and from the scheduled job.
// Safe to run any number of times: updates check their own state and reminders have a dedupe key.
import { type Tx, q, tx } from './db.ts'
import { CLAIM_HOURS } from './custody.ts'
import { logEvent, notify, notifyManagers, when } from './log.ts'

export const sweep = (clubId: string) => tx(async (c: Tx) => {
  const { rows: [{ got }] } = await c.query('select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as got', [clubId])
  if (!got) return // someone else is already sweeping this club

  await c.query(
    `update handovers h set status = 'expired', decided_at = now() from items i
     where i.id = h.item_id and i.club_id = $1 and h.status in ('offered','claimed') and h.expires_at < now() - interval '5 minutes'`, [clubId])

  // You already have it and your next booking began: that extends your turn.
  await c.query(
    `with started as (
       update bookings b set status = 'collected' from custody t, items i
       where i.id = b.item_id and i.club_id = $1 and t.item_id = b.item_id and t.ended_at is null
         and b.status = 'booked' and b.during @> now() and t.holder_id = b.user_id
       returning t.id, upper(b.during) as due)
     update custody t set due_at = s.due from started s where t.id = s.id`, [clubId])

  // Not collected 30 minutes in, although it was sitting in the store: release the slot.
  const missed = await c.query(
    `update bookings b set status = 'no_show' from custody t, items i
     where i.id = b.item_id and i.club_id = $1 and i.status = 'active' and t.item_id = b.item_id and t.ended_at is null
       and t.holder_id is null and t.started_at <= lower(b.during)
       and b.status = 'booked' and lower(b.during) < now() - interval '30 minutes'
     returning b.user_id, b.item_id, i.name, i.sticker`, [clubId])
  for (const b of missed.rows) {
    await logEvent(c, { club: clubId, item: b.item_id, actor: null, subject: b.user_id, kind: 'no_show' })
    await notify(c, { to: b.user_id, club: clubId, item: b.item_id, link: `/i/${b.sticker}`, body: `You did not collect the ${b.name} within 30 minutes, so the slot was released. If the store was shut, ask a manager to excuse it.` })
  }
  // The slot is over and the item never became available: not the booker's fault.
  await c.query(
    `update bookings b set status = 'unavailable' from items i
     where i.id = b.item_id and i.club_id = $1 and b.status = 'booked' and upper(b.during) < now()`, [clubId])

  // Reminders pause while the holder says they already gave it away.
  const due = await c.query(
    `select t.id, t.holder_id, t.due_at, t.due_at < now() as late, t.due_at < now() - interval '1 day' as very_late,
            floor(extract(epoch from now() - t.due_at) / 86400)::int as day, i.id as item_id, i.name, i.sticker, u.name as holder
     from custody t join items i on i.id = t.item_id join users u on u.id = t.holder_id
     where i.club_id = $1 and i.status = 'active' and t.ended_at is null and t.due_at < now() + interval '2 hours'
       and not exists (select from claims k where k.custody_id = t.id and k.status in ('open','denied') and k.filed_by = k.from_user)`, [clubId])
  for (const t of due.rows) {
    const base = { club: clubId, item: t.item_id, link: `/i/${t.sticker}` }
    if (!t.late) {
      await notify(c, { ...base, to: t.holder_id, dedupe: `due:${t.id}:${+t.due_at}`, body: `The ${t.name} is due back at ${when(t.due_at)}.` })
      continue
    }
    await notify(c, { ...base, to: t.holder_id, dedupe: `late:${t.id}:${t.day}`, body: `The ${t.name} is overdue. Return it or hand it over to be cleared.` })
    if (t.very_late) await notifyManagers(c, { ...base, dedupe: `late-mgr:${t.id}:${t.day}`, body: `${t.holder} has not returned the ${t.name}. It was due ${when(t.due_at)}.` }, [t.holder_id])
    const next = await c.query(
      `select id, user_id, lower(during) as starts from bookings
       where item_id = $1 and status = 'booked' and user_id <> $2 and lower(during) < now() + interval '12 hours' and upper(during) > now()`, [t.item_id, t.holder_id])
    for (const b of next.rows)
      await notify(c, { ...base, to: b.user_id, dedupe: `wait:${b.id}`, body: `The ${t.name} you booked for ${when(b.starts)} is late coming back from ${t.holder}. You can wait, ask them, or book something else.` })
  }

  const silent = await c.query(
    `select k.id, k.from_user, k.to_user, i.id as item_id, i.name, i.sticker from claims k join items i on i.id = k.item_id
     where i.club_id = $1 and k.status = 'open' and k.created_at < now() - make_interval(hours => $2)`, [clubId, CLAIM_HOURS])
  for (const k of silent.rows)
    await notifyManagers(c, { club: clubId, item: k.item_id, link: `/i/${k.sticker}`, dedupe: `silent:${k.id}`, body: `Nobody answered for ${CLAIM_HOURS} hours about who has the ${k.name}. Please decide.` }, [k.from_user, k.to_user])
})

export async function sweepAll() {
  // shortcut: one club after another, fine for hundreds; queue the clubs if this nears the function time limit
  for (const { id } of await q('select id from clubs where not is_demo')) await sweep(id)
  await q("delete from photos p where created_at < now() - interval '180 days' and not exists (select from issues i where i.photo_id = p.id and i.status = 'open') and not exists (select from issues i join handovers h on h.custody_id = i.custody_id and h.status = 'accepted' where h.before_photo = p.id and i.status = 'open')")
  await q('delete from sessions where expires_at < now()')
}
