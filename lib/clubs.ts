import { type Tx, Rule, isId, one, q, text, tx } from './db.ts'
import { logEvent, newCode, notify } from './log.ts'

export const createClub = (userId: string, name: string) => tx(async (c) => {
  await c.query('select 1 from users where id = $1 for no key update', [userId])
  const { n } = (await one(c, "select count(*)::int as n from members where user_id = $1 and role = 'manager' and active", [userId]))!
  if (n >= 5) throw new Rule('You already manage 5 clubs.')
  const label = text(name, 'A club name', 60)!
  if (label.length < 2) throw new Rule('A club name needs at least 2 letters.')
  const club = (await one(c, 'insert into clubs (name, invite_code) values ($1,$2) returning id', [label, newCode(10)]))!
  await c.query("insert into members (club_id, user_id, role) values ($1,$2,'manager')", [club.id, userId])
  await logEvent(c, { club: club.id, actor: userId, kind: 'club_created' })
  return club.id as string
})

export const joinClub = (userId: string, invite: string) => tx(async (c) => {
  const club = await one(c, 'select id from clubs where invite_code = $1 and not is_demo for share', [String(invite).toUpperCase()])
  if (!club) throw new Rule('This invite link no longer works. Ask a manager for the current one.')
  const added = await c.query(
    `insert into members (club_id, user_id) values ($1,$2)
     on conflict (club_id, user_id) do update set active = true, role = 'member' where not members.active`, [club.id, userId])
  if (added.rowCount) await logEvent(c, { club: club.id, actor: userId, kind: 'joined' })
  return club.id as string
})

/** Locks the club row, so two managers cannot demote each other at the same moment.
 *  NO KEY: a plain FOR UPDATE would block every insert that references the club, and deadlock with handovers. */
async function asManager(c: Tx, userId: string, clubId: string) {
  if (!isId(clubId)) throw new Rule('That club does not exist.')
  await c.query('select 1 from clubs where id = $1 for no key update', [clubId])
  const me = await one(c, "select 1 from members where club_id = $1 and user_id = $2 and role = 'manager' and active", [clubId, userId])
  if (!me) throw new Rule('Only a manager can do that.')
}

const keepOneManager = async (c: Tx, clubId: string, leaving: string) => {
  const other = await one(c, "select 1 from members where club_id = $1 and user_id <> $2 and role = 'manager' and active", [clubId, leaving])
  if (!other) throw new Rule('A club needs at least one manager. Make someone else a manager first.')
}

export const setRole = (userId: string, clubId: string, target: string, role: 'member' | 'manager') => tx(async (c) => {
  await asManager(c, userId, clubId)
  if (!isId(target) || !['member', 'manager'].includes(role)) throw new Rule('Choose a member.')
  if (role === 'member') await keepOneManager(c, clubId, target)
  const done = await c.query('update members set role = $3 where club_id = $1 and user_id = $2 and active and role <> $3', [clubId, target, role])
  if (!done.rowCount) return
  await logEvent(c, { club: clubId, actor: userId, subject: target, kind: role === 'manager' ? 'promoted' : 'demoted' })
  if (target !== userId) await notify(c, { to: target, club: clubId, link: `/c/${clubId}`, body: role === 'manager' ? 'You are now a manager of this club.' : 'You are no longer a manager of this club.' })
})

export const removeMember = (userId: string, clubId: string, target: string) => tx(async (c) => {
  await asManager(c, userId, clubId)
  if (!isId(target)) throw new Rule('Choose a member.')
  // Handover acceptance share-locks this row, so nobody can receive an item while being removed.
  const m = await one(c, 'select role from members where club_id = $1 and user_id = $2 and active for update', [clubId, target])
  if (!m) return
  if (m.role === 'manager') await keepOneManager(c, clubId, target)
  const held = await one(c, "select string_agg(i.name, ', ') as names from custody t join items i on i.id = t.item_id where i.club_id = $1 and t.holder_id = $2 and t.ended_at is null and i.status <> 'retired'", [clubId, target])
  if (held?.names) throw new Rule(`They are still responsible for: ${held.names}. Move those first.`)
  await c.query('update members set active = false where club_id = $1 and user_id = $2', [clubId, target])
  await c.query("update bookings b set status = 'cancelled' from items i where i.id = b.item_id and i.club_id = $1 and b.user_id = $2 and b.status = 'booked'", [clubId, target])
  await logEvent(c, { club: clubId, actor: userId, subject: target, kind: 'removed' })
})

/** Asks every holder to confirm. Catches gear that was passed on without a scan. */
export const startCheck = (userId: string, clubId: string) => tx(async (c) => {
  await asManager(c, userId, clubId)
  const started = await c.query("update clubs set check_at = clock_timestamp() where id = $1 and (check_at is null or check_at < now() - interval '1 day')", [clubId])
  if (!started.rowCount) throw new Rule('You already asked everyone in the last day.')
  const holders = await c.query(
    `select t.holder_id, string_agg(i.name, ', ' order by i.name) as names from custody t join items i on i.id = t.item_id
     where i.club_id = $1 and i.status = 'active' and t.ended_at is null and t.holder_id is not null
       and not exists (select from claims k where k.custody_id = t.id and k.status in ('open','denied') and k.filed_by = k.from_user)
     group by t.holder_id`, [clubId])
  if (!holders.rowCount) throw new Rule('Nobody has any gear to check right now.')
  await logEvent(c, { club: clubId, actor: userId, kind: 'check_started' })
  for (const h of holders.rows) await notify(c, { to: h.holder_id, club: clubId, link: `/c/${clubId}`, body: `Gear check. Do you still have: ${h.names}?` })
})

export const newInvite = (userId: string, clubId: string) => tx(async (c) => {
  await asManager(c, userId, clubId)
  await c.query('update clubs set invite_code = $2 where id = $1', [clubId, newCode(10)])
})

export const addItem = (userId: string, clubId: string, nameRaw: string, partsRaw: string) => tx(async (c) => {
  await asManager(c, userId, clubId)
  const name = text(nameRaw, 'A name', 80)!
  if (name.length < 2) throw new Rule('A name needs at least 2 letters.')
  const parts = [...new Set((partsRaw ?? '').split(/[\n,]/).map((p) => p.trim()).filter(Boolean))]
  if (parts.length > 20 || parts.some((p) => p.length > 40)) throw new Rule('List up to 20 parts, each under 40 characters.')
  const { n } = (await one(c, 'select count(*)::int as n from items where club_id = $1', [clubId]))!
  if (n >= 500) throw new Rule('A club can have up to 500 items.')
  const item = (await one(c, 'insert into items (club_id, name, parts, sticker) values ($1,$2,$3,$4) returning id, sticker', [clubId, name, parts, newCode(8)]))!
  await c.query("insert into custody (item_id, holder_id, how) values ($1, null, 'added')", [item.id])
  await logEvent(c, { club: clubId, item: item.id, actor: userId, kind: 'added' })
  return item.sticker as string
})

export async function savePhoto(userId: string, clubId: string, bytes: Buffer): Promise<string> {
  if (bytes.length > 600_000) throw new Rule('That photo is too large.')
  if (!(bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)) throw new Rule('Use a photo in JPEG format.')
  const rows = await q(
    `insert into photos (club_id, uploaded_by, bytes)
     select $1, $2, $3 where exists (select from members where club_id = $1 and user_id = $2 and active)
       and (select count(*) from photos where uploaded_by = $2 and created_at > now() - interval '1 hour') < 30
     returning id`, [clubId, userId, bytes])
  if (!rows[0]) throw new Rule('Could not save the photo. Wait a little and try again.')
  return rows[0].id
}
