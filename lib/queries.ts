// Read side. Every query is scoped to what this person may see.
import { isId, q } from './db.ts'

export type Club = { id: string; name: string; role: 'member' | 'manager'; is_demo: boolean; invite_code: string }
export const clubsOf = (userId: string) =>
  q<Club>('select c.id, c.name, m.role, c.is_demo, c.invite_code from members m join clubs c on c.id = m.club_id where m.user_id = $1 and m.active order by c.name', [userId])

export async function clubFor(userId: string, clubId: string): Promise<Club | null> {
  if (!isId(clubId)) return null
  return (await clubsOf(userId)).find((c) => c.id === clubId) ?? null
}

/** A gear check was started and this holder has not answered it yet. */
const WAITING = `(t.holder_id is not null and i.status = 'active' and coalesce(c.check_at > greatest(t.started_at, t.seen_at), false)
  and not exists (select from claims k where k.item_id = i.id and k.status in ('open','denied') and k.filed_by = k.from_user)) as waiting`

export type Row = {
  id: string; name: string; sticker: string; status: string; holder_id: string | null; holder: string | null
  due_at: Date | null; contested: boolean; problems: number; next_from: Date | null; next_who: string | null; waiting: boolean
}
export const gear = (clubId: string) =>
  q<Row>(
    `select i.id, i.name, i.sticker, i.status, t.holder_id, u.name as holder, t.due_at,
       exists (select from claims k where k.item_id = i.id and k.status in ('open','denied') and k.filed_by = k.from_user) as contested,
       (select count(*)::int from issues s where s.item_id = i.id and s.status = 'open') as problems,
       n.starts as next_from, n.name as next_who, ${WAITING}
     from items i join clubs c on c.id = i.club_id join custody t on t.item_id = i.id and t.ended_at is null left join users u on u.id = t.holder_id
     left join lateral (select lower(b.during) as starts, bu.name from bookings b join users bu on bu.id = b.user_id
       where b.item_id = i.id and b.status = 'booked' and upper(b.during) > now() order by b.during limit 1) n on true
     where i.club_id = $1 and i.status <> 'retired' order by i.name`, [clubId])

export async function itemPage(userId: string, sticker: string) {
  const [item] = await q(
    `select i.*, c.name as club, c.is_demo, m.role, t.id as turn_id, t.holder_id, u.name as holder, t.due_at, t.started_at, t.how, ${WAITING}
     from items i join clubs c on c.id = i.club_id join members m on m.club_id = i.club_id and m.user_id = $2 and m.active
     join custody t on t.item_id = i.id and t.ended_at is null left join users u on u.id = t.holder_id
     where i.sticker = $1`, [String(sticker).toUpperCase(), userId])
  if (!item) return null
  const manager = item.role === 'manager'
  const [bookings, claims, issues, people, history] = await Promise.all([
    q(`select b.id, b.user_id, u.name, lower(b.during) as starts, upper(b.during) as ends, b.status from bookings b join users u on u.id = b.user_id
       where b.item_id = $1 and ((b.status in ('booked','collected') and upper(b.during) > now()) or (b.status = 'no_show' and lower(b.during) > now() - interval '30 days')) order by b.during`, [item.id]),
    q(`select k.*, f.name as from_name, t.name as to_name, k.created_at < now() - interval '24 hours' as waited from claims k join users f on f.id = k.from_user left join users t on t.id = k.to_user
       where k.item_id = $1 and k.status in ('open','denied') and ($2 or $3 in (k.from_user, k.to_user) or k.filed_by = k.from_user) order by k.created_at`, [item.id, manager, userId]),
    q(`select s.*, t.holder_id as against, u.name as against_name, r.name as reporter, s.created_at > now() - interval '24 hours' as fresh,
         (select h.before_photo from handovers h where h.custody_id = s.custody_id and h.status = 'accepted') as before_photo
       from issues s join custody t on t.id = s.custody_id left join users u on u.id = t.holder_id join users r on r.id = s.reported_by
       where s.item_id = $1 and s.status = 'open' order by s.created_at`, [item.id]),
    q("select u.id, u.name from members m join users u on u.id = m.user_id where m.club_id = $1 and m.active order by u.name", [item.club_id]),
    // The trail is for managers and people who have actually held the item.
    q(`select e.id, e.kind, e.note, e.at, a.name as actor, s.name as subject from events e left join users a on a.id = e.actor_id left join users s on s.id = e.subject_id
       where e.item_id = $1 and ($2 or exists (select from custody t where t.item_id = $1 and t.holder_id = $3)) order by e.id desc limit 40`, [item.id, manager, userId]),
  ])
  return { item, manager, bookings, claims, issues, people, history }
}

export async function handoverView(userId: string, id: string) {
  if (!isId(id)) return null
  const [h] = await q(
    `select h.id, h.status, h.code, h.expires_at, h.created_by, h.to_user, h.to_store, h.note, h.condition, h.before_photo, h.expires_at > now() as live,
       i.id as item_id, i.name as item, i.sticker, i.parts, i.club_id, g.name as giver, r.name as receiver, t.holder_id, t.due_at, c.is_demo, c.invite_code,
       array(select s.part from issues s where s.item_id = i.id and s.status = 'open' and s.kind = 'missing_part') as known_missing,
       array(select s.note from issues s where s.item_id = i.id and s.status = 'open' and s.kind = 'damage') as known_damage,
       (select upper(b.during) from bookings b where b.item_id = i.id and b.user_id = h.to_user and b.status = 'booked' and lower(b.during) <= now() + interval '1 hour' and upper(b.during) > now() order by b.during limit 1) as my_booking_ends,
       n.name as next_who, n.starts as next_from
     from handovers h join items i on i.id = h.item_id join clubs c on c.id = i.club_id join custody t on t.id = h.custody_id join users g on g.id = h.created_by left join users r on r.id = h.to_user
     join members m on m.club_id = i.club_id and m.user_id = $2 and m.active
     left join lateral (select u.name, lower(b.during) as starts from bookings b join users u on u.id = b.user_id
       where b.item_id = i.id and b.status = 'booked' and b.user_id is distinct from h.to_user and upper(b.during) > now() order by b.during limit 1) n on true
     where h.id = $1 and $2 in (h.created_by, h.to_user)`, [id, userId])
  return h ?? null
}

export const inbox = (userId: string) =>
  q("select n.id, n.body, n.link, n.created_at, n.read_at from notices n join members m on m.club_id = n.club_id and m.user_id = n.user_id and m.active where n.user_id = $1 order by n.created_at desc limit 60", [userId])
export const unread = async (userId: string) => (await q('select count(*)::int as n from notices where user_id = $1 and read_at is null', [userId]))[0].n as number

export const myBookings = (userId: string, clubId: string) =>
  q("select b.id, i.name, i.sticker, lower(b.during) as starts, upper(b.during) as ends from bookings b join items i on i.id = b.item_id where b.user_id = $1 and i.club_id = $2 and b.status = 'booked' and upper(b.during) > now() order by b.during", [userId, clubId])

export const manageData = async (clubId: string) => {
  const [people, claims, issues] = await Promise.all([
    q("select u.id, u.name, m.role, (select count(*)::int from custody t join items i on i.id = t.item_id where i.club_id = $1 and t.holder_id = u.id and t.ended_at is null and i.status <> 'retired') as holding from members m join users u on u.id = m.user_id where m.club_id = $1 and m.active order by m.role, u.name", [clubId]),
    q("select k.id, i.name as item, i.sticker, f.name as from_name, t.name as to_name, k.status from claims k join items i on i.id = k.item_id join users f on f.id = k.from_user left join users t on t.id = k.to_user where i.club_id = $1 and k.status in ('open','denied') order by k.created_at", [clubId]),
    q("select s.id, i.name as item, i.sticker, s.kind, s.part, s.note, u.name as against from issues s join items i on i.id = s.item_id join custody t on t.id = s.custody_id left join users u on u.id = t.holder_id where i.club_id = $1 and s.status = 'open' and i.status <> 'retired' order by s.created_at", [clubId]),
  ])
  return { people, claims, issues }
}

/** Photos: managers, the uploader, and the people on either side of what it shows. */
export async function photoFor(userId: string, id: string): Promise<Buffer | null> {
  if (!isId(id)) return null
  const [p] = await q(
    `select p.bytes from photos p join members m on m.club_id = p.club_id and m.user_id = $2 and m.active
     where p.id = $1 and (m.role = 'manager' or p.uploaded_by = $2
       or exists (select from issues s join custody t on t.id = s.custody_id where s.photo_id = p.id and t.holder_id = $2)
       or exists (select from handovers h where (h.photo_id = p.id and $2 in (h.created_by, h.to_user))
         -- Someone who scanned but did not take it stops seeing the earlier photo.
         or (h.before_photo = p.id and ($2 = h.created_by or ($2 = h.to_user and h.status in ('claimed','accepted'))))))`, [id, userId])
  return p?.bytes ?? null
}
