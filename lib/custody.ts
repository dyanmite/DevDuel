// The heart of Baton: you stay responsible until someone else accepts.
//
// Every function here follows the same shape:
//   1. lock the item row, so everything about one item happens one at a time
//   2. re-read the facts after getting the lock (they may have changed while waiting)
//   3. check the rule, then write
import { type Tx, Rule, isId, one, q, text, tx } from './db.ts'
import { logEvent, newCode, notify, notifyManagers } from './log.ts'

export const CODE_SECONDS = 60
export const INSPECT_MINUTES = 10
export const CLAIM_HOURS = 24
const DEFAULT_LOAN_DAYS = 3

export type Turn = { id: string; holder_id: string | null; due_at: Date | null; started_at: Date; how: string }
export type Locked = {
  item: { id: string; club_id: string; name: string; sticker: string; parts: string[]; status: string }
  turn: Turn
  isManager: boolean
}

export async function lockItem(c: Tx, userId: string, itemId: string): Promise<Locked> {
  if (!isId(itemId)) throw new Rule('That item does not exist.')
  const item = await one(c, 'select * from items where id = $1 for update', [itemId])
  if (!item) throw new Rule('That item does not exist.')
  const me = await one(c, 'select role from members where club_id = $1 and user_id = $2 and active for share', [item.club_id, userId])
  if (!me) throw new Rule('Only members of this club can do that.')
  const turn = await one<Turn>(c, 'select * from custody where item_id = $1 and ended_at is null', [itemId])
  if (!turn) throw new Error(`item ${itemId} has no holder`)
  return { item, turn, isManager: me.role === 'manager' }
}

const nameOf = async (c: Tx, id: string | null) =>
  id ? (await one(c, 'select name from users where id = $1', [id]))!.name : 'the club store'

const linkTo = (item: Locked['item']) => `/i/${item.sticker}`

async function openHolderClaim(c: Tx, itemId: string) {
  return one(c, "select * from claims where item_id = $1 and status in ('open','denied') and filed_by = from_user", [itemId])
}

/** The only code path that changes who is responsible. The caller must hold the item lock. */
async function move(
  c: Tx, { item, turn }: Locked,
  m: { to: string | null; how: 'signed' | 'late' | 'manager'; actor: string; note?: string | null },
) {
  if (m.to === turn.holder_id) throw new Rule('They already have this item.')
  if (m.to) {
    const active = await one(c, 'select 1 from members where club_id = $1 and user_id = $2 and active for share', [item.club_id, m.to])
    if (!active) throw new Rule('That person is no longer a member of this club.')
  }
  if (turn.holder_id)
    await c.query("update bookings set status = 'done' where item_id = $1 and user_id = $2 and status = 'collected'", [item.id, turn.holder_id])

  let due: Date | null = null
  if (m.to) {
    const booking = await one(c,
      `update bookings set status = 'collected' where id = (
         select id from bookings where item_id = $1 and user_id = $2 and status = 'booked'
           and lower(during) <= clock_timestamp() + interval '1 hour' and upper(during) > clock_timestamp()
         order by during limit 1)
       returning upper(during) as due`, [item.id, m.to])
    // Your booking sets your deadline. Without one you inherit the giver's: passing it on never extends it.
    due = booking?.due ?? turn.due_at ?? (await one(c,
      `select greatest(clock_timestamp() + interval '1 hour', least(clock_timestamp() + make_interval(days => $2), min(lower(during)))) as due
       from bookings where item_id = $1 and status = 'booked' and upper(during) > clock_timestamp()`, [item.id, DEFAULT_LOAN_DAYS]))!.due
  }
  const ended = await one(c, 'update custody set ended_at = greatest(clock_timestamp(), started_at) where id = $1 and ended_at is null returning ended_at::text as at', [turn.id])
  await c.query('insert into custody (item_id, holder_id, how, due_at, started_at) values ($1,$2,$3,$4,$5::timestamptz)', [item.id, m.to, m.how, due, ended.at])
  // Anything still open was about the turn that just ended.
  await c.query("update handovers set status = 'cancelled', decided_at = now() where item_id = $1 and status in ('offered','claimed')", [item.id])
  await c.query("update claims set status = 'void', decided_at = now() where item_id = $1 and status in ('open','denied')", [item.id])
  await logEvent(c, { club: item.club_id, item: item.id, actor: m.actor, subject: m.to, kind: `moved_${m.how}`, note: m.note })
}

// ---------- Signed handover: offer, scan, inspect, accept ----------

export const offer = (userId: string, itemId: string, toStore: boolean) => tx(async (c) => {
  const locked = await lockItem(c, userId, itemId)
  const { item, turn, isManager } = locked
  if (item.status !== 'active') throw new Rule('This item is marked missing or retired, so it cannot be handed over.')
  if (turn.holder_id ? turn.holder_id !== userId : !isManager)
    throw new Rule(turn.holder_id ? `Only ${await nameOf(c, turn.holder_id)} can hand this over right now.` : 'Only a manager can hand out gear from the store.')
  if (toStore && !turn.holder_id) throw new Rule('This item is already in the store.')
  if (await openHolderClaim(c, itemId)) throw new Rule('You reported that you already gave this away. Withdraw that report first.')

  const open = await one(c, "select *, expires_at > clock_timestamp() as live from handovers where item_id = $1 and status in ('offered','claimed')", [itemId])
  if (open?.status === 'claimed' && open.live && open.created_by === userId && open.to_store === toStore) return open.id as string
  if (open?.status === 'claimed' && open.live && open.created_by !== userId) throw new Rule('Another manager is handing this out right now.')
  if (open) await c.query("update handovers set status = 'cancelled', decided_at = now() where id = $1", [open.id])
  const row = await one(c,
    `insert into handovers (item_id, custody_id, created_by, to_store, code, expires_at, before_photo)
     values ($1,$2,$3,$4,$5, clock_timestamp() + make_interval(secs => $6),
       -- Only the photo from the handover that began this turn. An older one could blame the wrong person.
       (select h.photo_id from handovers h join custody p on p.id = h.custody_id join custody cur on cur.id = $2
        where p.item_id = $1 and p.ended_at = cur.started_at and h.status = 'accepted' order by h.decided_at desc limit 1)) returning id`,
    [itemId, turn.id, userId, toStore, newCode(6), CODE_SECONDS])
  return row!.id as string
})

/** Reads a handover and takes its item's lock, in that order, then reads it again under the lock. */
async function lockHandover(c: Tx, userId: string, id: string) {
  const ref = isId(id) && (await one(c, 'select item_id from handovers where id = $1', [id]))
  if (!ref) throw new Rule('That handover does not exist.')
  const locked = await lockItem(c, userId, ref.item_id)
  const h = await one(c, 'select *, expires_at > clock_timestamp() as live from handovers where id = $1', [id])
  return { ...locked, h: h! }
}

/** The code on screen changes every minute, so a forwarded screenshot is soon useless. */
export const refreshCode = (userId: string, id: string) => tx(async (c) => {
  const { h } = await lockHandover(c, userId, id)
  if (h.created_by !== userId) throw new Rule('Only the person handing it over can do that.')
  if (h.status === 'claimed' && !h.live) {
    await c.query("update handovers set status = 'expired', decided_at = now() where id = $1", [id])
  } else if (h.status === 'offered') {
    await c.query('update handovers set code = $2, expires_at = clock_timestamp() + make_interval(secs => $3) where id = $1', [id, newCode(6), CODE_SECONDS])
  }
})

/** Scanning reserves the handover for one person while they inspect. Responsibility has NOT moved yet. */
export const scan = (userId: string, rawCode: string) => tx(async (c) => {
  const code = String(rawCode).toUpperCase().replace(/[^0-9A-Z]/g, '')
  const ref = await one(c, 'select id from handovers where code = $1 order by created_at desc limit 1', [code])
  if (!ref) throw new Rule('That code is not valid any more. Codes change every minute, so ask for the one on their screen now.')
  const { item, h, isManager } = await lockHandover(c, userId, ref.id)
  if (h.code !== code) throw new Rule('That code just changed. Ask for the one on their screen now.')
  if (h.to_user === userId && (h.status === 'accepted' || (h.status === 'claimed' && h.live))) return h.id as string // same phone, second tap
  if (h.status === 'claimed' && h.live) throw new Rule(`${await nameOf(c, h.to_user)} scanned first and is checking the ${item.name} now.`)
  if (h.status === 'accepted') throw new Rule(`Too late: ${await nameOf(c, h.to_user)} already accepted the ${item.name}.`)
  if (h.status !== 'offered' || !h.live) throw new Rule('That code has expired. Ask for the one on their screen now.')
  if (h.created_by === userId) throw new Rule('You cannot accept your own handover. The other person has to scan this.')
  if (h.to_store && !isManager) throw new Rule('This is being returned to the store, so a manager has to scan it.')
  await c.query(
    "update handovers set status = 'claimed', to_user = $2, expires_at = clock_timestamp() + make_interval(mins => $3) where id = $1",
    [h.id, userId, INSPECT_MINUTES])
  return h.id as string
})

export type Inspection = { condition: 'good' | 'damaged'; missing: string[]; note?: string | null; photoId?: string | null }

/** The moment responsibility moves. Retrying after a dropped connection gives the same answer. */
export const accept = (userId: string, id: string, seen: Inspection) => tx(async (c) => {
  const locked = await lockHandover(c, userId, id)
  const { item, turn, h } = locked
  if (h.to_user !== userId) throw new Rule('Someone else is accepting this handover.')
  if (h.status === 'accepted') return
  if (h.status === 'cancelled') throw new Rule('The handover was cancelled. Nothing changed, and you are not responsible for this item.')
  if (h.status !== 'claimed' || !h.live) throw new Rule('Your 10 minutes to check it ran out. Scan the code again.')
  if (turn.id !== h.custody_id || item.status !== 'active') throw new Rule('This item changed hands or was marked missing meanwhile. Nothing changed.')
  if (!['good', 'damaged'].includes(seen.condition)) throw new Rule('Say whether it is in good condition.')
  if (seen.missing.some((p) => !item.parts.includes(p))) throw new Rule('That part is not on the list for this item.')
  const note = text(seen.note, 'A note on the damage', 300, seen.condition === 'damaged')

  const update = await c.query(
    "update handovers set status = 'accepted', condition = $2, note = $3, photo_id = $4, decided_at = now() where id = $1",
    [id, seen.condition, note, seen.photoId ?? null])
  if (update.rowCount !== 1) throw new Error('handover vanished')
  // Problems are recorded against the turn that is ending. Already-known missing parts stay with whoever lost them.
  const found: string[] = []
  for (const part of new Set(seen.missing)) {
    const added = await c.query(
      `insert into issues (item_id, kind, part, custody_id, reported_by, photo_id) values ($1,'missing_part',$2,$3,$4,$5)
       on conflict (item_id, part) where status = 'open' and kind = 'missing_part' do nothing`,
      [item.id, part, turn.id, userId, seen.photoId ?? null])
    if (added.rowCount) found.push(part)
  }
  if (seen.condition === 'damaged')
    await c.query("insert into issues (item_id, kind, note, custody_id, reported_by, photo_id) values ($1,'damage',$2,$3,$4,$5)", [item.id, note, turn.id, userId, seen.photoId ?? null])

  const problems = [found.length && `missing: ${found.join(', ')}`, seen.condition === 'damaged' && `damage: ${note}`].filter(Boolean).join('; ')
  await move(c, locked, { to: h.to_store ? null : userId, how: 'signed', actor: userId, note: problems || note })
  const who = await nameOf(c, userId)
  await notify(c, {
    to: turn.holder_id, club: item.club_id, item: item.id, link: linkTo(item),
    body: `${who} accepted the ${item.name}. You are no longer responsible for it.${problems ? ` They noted ${problems}. You can reply for 24 hours.` : ''}`,
  })
  if (problems) await notifyManagers(c, { club: item.club_id, item: item.id, link: linkTo(item), body: `Problem noted on the ${item.name}: ${problems}.` }, [userId, turn.holder_id])
})

export const refuse = (userId: string, id: string, why: string) => tx(async (c) => {
  const { item, turn, h } = await lockHandover(c, userId, id)
  if (h.to_user !== userId) throw new Rule('Someone else is checking this item.')
  if (h.status === 'refused') return
  if (h.status !== 'claimed') throw new Rule('This handover is already closed.')
  const reason = text(why, 'A reason')
  await c.query("update handovers set status = 'refused', note = $2, decided_at = now() where id = $1", [id, reason])
  await logEvent(c, { club: item.club_id, item: item.id, actor: userId, subject: turn.holder_id, kind: 'refused', note: reason })
  await notify(c, {
    to: h.created_by, club: item.club_id, item: item.id, link: linkTo(item),
    body: `${await nameOf(c, userId)} did not accept the ${item.name}: ${reason}. ${turn.holder_id ? 'You are still responsible, so keep it with you.' : 'It stays in the store.'}`,
  })
})

export const cancelHandover = (userId: string, id: string) => tx(async (c) => {
  const { h } = await lockHandover(c, userId, id)
  if (h.created_by !== userId) throw new Rule('Only the person handing it over can cancel.')
  if (h.status === 'accepted') throw new Rule('Too late to cancel: it was already accepted.')
  if (['offered', 'claimed'].includes(h.status)) await c.query("update handovers set status = 'cancelled', decided_at = now() where id = $1", [id])
})

// ---------- It changed hands without a signature ----------

/** `gaveTo`: a member id, or 'store'. `haveIt`: the person filing says they are the one holding it. */
export const fileClaim = (
  userId: string, itemId: string,
  f: { gaveTo?: string; haveIt?: boolean; happenedAt: Date; note?: string | null },
) => tx(async (c) => {
  const { item, turn } = await lockItem(c, userId, itemId)
  if (item.status === 'retired') throw new Rule('This item is retired.')
  if (!turn.holder_id) throw new Rule('The record says this is in the store. Ask a manager to correct it.')
  const mine = turn.holder_id === userId
  if (f.haveIt ? mine : !mine) throw new Rule(f.haveIt ? 'You are already recorded as having this.' : 'Only the recorded holder can report giving it away.')
  const to = f.haveIt ? userId : f.gaveTo === 'store' ? null : f.gaveTo
  if (to === undefined || (to !== null && !isId(to))) throw new Rule('Choose who has it.')
  if (to === userId && !f.haveIt) throw new Rule('Choose someone other than yourself.')
  if (to && !(await one(c, 'select 1 from members where club_id = $1 and user_id = $2 and active', [item.club_id, to]))) throw new Rule('That person is not a member of this club.')
  if (Number.isNaN(f.happenedAt.getTime()) || f.happenedAt > new Date()) throw new Rule('Choose a time that has already passed.')
  if (f.happenedAt < turn.started_at) throw new Rule(`That is before ${mine ? 'you' : 'they'} had it. Check the time.`)
  const claim = await one(c,
    'insert into claims (item_id, custody_id, from_user, to_user, filed_by, happened_at, note) values ($1,$2,$3,$4,$5,$6,$7) returning id',
    [item.id, turn.id, turn.holder_id, to, userId, f.happenedAt, text(f.note, 'The note', 300, false)])
  if (mine) await c.query("update handovers set status = 'cancelled', decided_at = now() where item_id = $1 and status in ('offered','claimed')", [item.id])
  await logEvent(c, { club: item.club_id, item: item.id, actor: userId, subject: mine ? to : turn.holder_id, kind: mine ? (to ? 'claimed_gave' : 'claimed_left') : 'claimed_have', note: f.note })
  const who = await nameOf(c, userId)
  const base = { club: item.club_id, item: item.id, link: linkTo(item) }
  if (!mine) await notify(c, { ...base, to: turn.holder_id, body: `${who} says they have the ${item.name} now. Confirm it and you are no longer responsible.` })
  else if (to) await notify(c, { ...base, to, body: `${who} says they gave you the ${item.name}. Do you have it?` })
  else await notifyManagers(c, { ...base, body: `${who} says they left the ${item.name} in the store. Please check and confirm.` }, [userId])
  return claim!.id as string
})

async function lockClaim(c: Tx, userId: string, id: string) {
  const ref = isId(id) && (await one(c, 'select item_id from claims where id = $1', [id]))
  if (!ref) throw new Rule('That report does not exist.')
  const locked = await lockItem(c, userId, ref.item_id)
  const claim = (await one(c, "select *, created_at < clock_timestamp() - make_interval(hours => $2) as waited from claims where id = $1", [id, CLAIM_HOURS]))!
  return { ...locked, claim }
}

const closeClaim = (c: Tx, id: string, status: string, by: string, note: string | null = null) =>
  c.query('update claims set status = $2, decided_by = $3, decision_note = $4, decided_at = now() where id = $1', [id, status, by, note])

/** The other person answers. Yes moves responsibility. No sends it to a manager. Silence does neither. */
export const answerClaim = (userId: string, id: string, yes: boolean) => tx(async (c) => {
  const locked = await lockClaim(c, userId, id)
  const { item, claim, isManager } = locked
  const filedByGiver = claim.filed_by === claim.from_user
  const mayAnswer = filedByGiver ? (claim.to_user ? claim.to_user === userId : isManager && userId !== claim.from_user) : claim.from_user === userId
  if (!mayAnswer) throw new Rule('Only the other person can answer this.')
  if (claim.status === (yes ? 'confirmed' : 'denied')) return
  if (!['open', 'denied'].includes(claim.status)) throw new Rule('This report is already closed.')
  const base = { club: item.club_id, item: item.id, link: linkTo(item) }
  if (yes) {
    await closeClaim(c, id, 'confirmed', userId)
    await move(c, locked, { to: claim.to_user, how: 'late', actor: userId, note: claim.note })
    await notify(c, { ...base, to: claim.filed_by, body: `${await nameOf(c, userId)} confirmed. The record for the ${item.name} is up to date.` })
  } else {
    await c.query("update claims set status = 'denied' where id = $1", [id])
    await logEvent(c, { club: item.club_id, item: item.id, actor: userId, subject: claim.filed_by, kind: 'claim_denied' })
    await notify(c, { ...base, to: claim.filed_by, body: `${await nameOf(c, userId)} says that did not happen. A manager will decide about the ${item.name}.` })
    await notifyManagers(c, { ...base, body: `Two people disagree about who has the ${item.name}. Please decide.` }, [claim.from_user, claim.to_user])
  }
})

export const withdrawClaim = (userId: string, id: string) => tx(async (c) => {
  const { item, claim } = await lockClaim(c, userId, id)
  if (claim.filed_by !== userId) throw new Rule('Only the person who reported this can withdraw it.')
  if (!['open', 'denied'].includes(claim.status)) return
  await closeClaim(c, id, 'withdrawn', userId)
  await logEvent(c, { club: item.club_id, item: item.id, actor: userId, kind: 'claim_withdrawn' })
})

export const ruleOnClaim = (userId: string, id: string, uphold: boolean, why: string) => tx(async (c) => {
  const locked = await lockClaim(c, userId, id)
  const { item, claim, isManager } = locked
  if (!isManager) throw new Rule('Only a manager can decide this.')
  if (userId === claim.from_user || userId === claim.to_user) throw new Rule('You are part of this disagreement, so another manager has to decide. If there is none, make a trusted member a manager.')
  if (!['open', 'denied'].includes(claim.status)) throw new Rule('This report is already closed.')
  if (claim.status === 'open' && !claim.waited) throw new Rule(`Give them ${CLAIM_HOURS} hours to answer first.`)
  const reason = text(why, 'A reason')
  await closeClaim(c, id, uphold ? 'upheld' : 'rejected', userId, reason)
  if (uphold) await move(c, locked, { to: claim.to_user, how: 'manager', actor: userId, note: reason })
  else await logEvent(c, { club: item.club_id, item: item.id, actor: userId, subject: claim.from_user, kind: 'claim_rejected', note: reason })
  const holder = await nameOf(c, uphold ? claim.to_user : claim.from_user)
  for (const person of [claim.from_user, claim.to_user])
    await notify(c, { to: person, club: item.club_id, item: item.id, link: linkTo(item), body: `A manager decided that ${holder} has the ${item.name}. Reason: ${reason}` })
})

/** The holder's answer to a gear check. Does nothing if nobody asked, or on a second tap. */
export const stillHave = (userId: string, itemId: string) => tx(async (c) => {
  const { item, turn } = await lockItem(c, userId, itemId)
  if (turn.holder_id !== userId) throw new Rule('The record says someone else has this now.')
  if (await openHolderClaim(c, itemId)) throw new Rule('You reported that you already gave this away. Withdraw that report first.')
  const said = await c.query('update custody t set seen_at = clock_timestamp() from clubs c where t.id = $1 and c.id = $2 and c.check_at > greatest(t.started_at, t.seen_at)', [turn.id, item.club_id])
  if (said.rowCount) await logEvent(c, { club: item.club_id, item: item.id, actor: userId, kind: 'still_have' })
})

/** Manager override. Always possible, never silent. */
export const managerMove = (userId: string, itemId: string, to: string | null, why: string) => tx(async (c) => {
  const locked = await lockItem(c, userId, itemId)
  const { item, turn, isManager } = locked
  if (!isManager) throw new Rule('Only a manager can do that.')
  if (item.status !== 'active') throw new Rule('Mark the item as found first.')
  if (to !== null && !isId(to)) throw new Rule('Choose who has it.')
  const claim = await openHolderClaim(c, itemId)
  if (claim && [claim.from_user, claim.to_user].includes(userId)) throw new Rule('You are part of an open disagreement about this item, so another manager has to decide.')
  const reason = text(why, 'A reason')
  await move(c, locked, { to, how: 'manager', actor: userId, note: reason })
  const [manager, holder] = [await nameOf(c, userId), await nameOf(c, to)]
  for (const person of new Set([turn.holder_id, to]))
    if (person !== userId) await notify(c, { to: person, club: item.club_id, item: item.id, link: linkTo(item), body: `${manager} recorded that ${holder} has the ${item.name}. Reason: ${reason}` })
})

// ---------- Problems with the item itself ----------

/** Within an hour of accepting, a fault you find counts against the turn before yours, clearly labelled. */
export const reportDamage = (userId: string, itemId: string, noteRaw: string, photoId: string | null) => tx(async (c) => {
  const { item, turn } = await lockItem(c, userId, itemId)
  if (turn.holder_id !== userId) throw new Rule('Only the person who has it can report damage.')
  const note = text(noteRaw, 'A description')
  const before = await one(c,
    `select p.id, p.holder_id from custody p join custody cur on cur.id = $2
     where p.item_id = $1 and p.id <> cur.id and cur.started_at > clock_timestamp() - interval '1 hour'
     order by p.ended_at desc, p.started_at desc limit 1`, [item.id, turn.id])
  await c.query("insert into issues (item_id, kind, note, custody_id, reported_by, photo_id, after_acceptance) values ($1,'damage',$2,$3,$4,$5,$6)",
    [item.id, note, before?.id ?? turn.id, userId, photoId, !!before])
  await logEvent(c, { club: item.club_id, item: item.id, actor: userId, subject: before?.holder_id, kind: before ? 'damage_after' : 'damage_own', note })
  const base = { club: item.club_id, item: item.id, link: linkTo(item) }
  await notifyManagers(c, { ...base, body: `${await nameOf(c, userId)} reported damage on the ${item.name}: ${note}` }, [userId])
  if (before) await notify(c, { ...base, to: before.holder_id, body: `Damage was reported on the ${item.name} soon after your turn: ${note}. You can reply for 24 hours.` })
})

async function lockIssue(c: Tx, userId: string, id: string) {
  const ref = isId(id) && (await one(c, 'select item_id from issues where id = $1', [id]))
  if (!ref) throw new Rule('That problem does not exist.')
  const locked = await lockItem(c, userId, ref.item_id)
  const issue = (await one(c,
    `select i.*, t.holder_id as against, i.created_at > clock_timestamp() - interval '24 hours' as fresh
     from issues i join custody t on t.id = i.custody_id where i.id = $1`, [id]))!
  return { ...locked, issue }
}

export const replyToIssue = (userId: string, id: string, reply: string) => tx(async (c) => {
  const { item, issue } = await lockIssue(c, userId, id)
  if (issue.against !== userId) throw new Rule('Only the person it was recorded against can reply.')
  if (issue.reply || !issue.fresh) throw new Rule('The time to reply has passed, or you already replied.')
  const words = text(reply, 'A reply')
  await c.query('update issues set reply = $2 where id = $1', [id, words])
  await logEvent(c, { club: item.club_id, item: item.id, actor: userId, kind: 'issue_reply', note: words })
})

export const resolveIssue = (userId: string, id: string, how: string) => tx(async (c) => {
  const { item, issue, isManager } = await lockIssue(c, userId, id)
  if (!isManager) throw new Rule('Only a manager can close this.')
  if (issue.against === userId) throw new Rule('This was recorded against you, so another manager has to close it.')
  if (issue.status === 'resolved') return
  const words = text(how, 'What was done')
  await c.query("update issues set status = 'resolved', resolution = $2, resolved_at = now() where id = $1", [id, words])
  await logEvent(c, { club: item.club_id, item: item.id, actor: userId, subject: issue.against, kind: 'issue_resolved', note: words })
  await notify(c, { to: issue.against, club: item.club_id, item: item.id, link: linkTo(item), body: `The problem recorded on the ${item.name} was closed: ${words}` })
})

export const setItemStatus = (userId: string, itemId: string, status: 'active' | 'missing' | 'retired', why: string) => tx(async (c) => {
  const { item, turn, isManager } = await lockItem(c, userId, itemId)
  if (item.status === status) return
  if (item.status === 'retired') throw new Rule('This item is retired.')
  if (!isManager && (status === 'retired' || turn.holder_id !== userId)) throw new Rule('Only a manager or the person who has it can do that.')
  if (status === 'retired' && turn.holder_id && item.status !== 'missing') throw new Rule('Get it back to the store, or mark it missing, before retiring it.')
  const note = text(why, 'A note')
  await c.query('update items set status = $2 where id = $1', [item.id, status])
  await logEvent(c, { club: item.club_id, item: item.id, actor: userId, kind: status === 'active' ? 'found' : status, note })
  const base = { club: item.club_id, item: item.id, link: linkTo(item) }
  if (status !== 'active') {
    await c.query("update handovers set status = 'cancelled', decided_at = now() where item_id = $1 and status in ('offered','claimed')", [item.id])
    const next = await c.query("select user_id from bookings where item_id = $1 and status = 'booked'", [item.id])
    for (const b of next.rows) await notify(c, { ...base, to: b.user_id, body: `The ${item.name} you booked is ${status}. Please plan for something else.` })
    if (status === 'retired') await c.query("update bookings set status = 'unavailable' where item_id = $1 and status = 'booked'", [item.id])
  }
  await notifyManagers(c, { ...base, body: `The ${item.name} was marked ${status === 'active' ? 'found' : status}: ${note}` }, [userId])
})

/** Used by the live race demo and by nothing else. */
export const codeOf = async (id: string) => (await q('select code from handovers where id = $1', [id]))[0].code as string
