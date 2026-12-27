'use server'
// Thin layer: read the form, call one rule function, turn a broken rule into a message.
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { after } from 'next/server'
import { currentUser, endSession, ipHash, safePath, startSession, type Me } from '@/lib/auth.ts'
import { book, cancelBooking, excuseNoShow } from '@/lib/bookings.ts'
import * as clubs from '@/lib/clubs.ts'
import * as custody from '@/lib/custody.ts'
import { Rule, isId, q } from '@/lib/db.ts'
import { createDemo, demoPeople, runRace, type RaceResult } from '@/lib/demo.ts'
import { deliverPush } from '@/lib/push.ts'

export type Result = { error?: string; ok?: string }
const s = (fd: FormData, key: string) => { const v = fd.get(key); return typeof v === 'string' ? v : '' }
/** datetime-local has no zone; campus time is India time. */
const ist = (v: string) => new Date(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(v) ? `${v}:00+05:30` : NaN)

async function run(work: (me: Me) => Promise<string | void>, ok = 'Done'): Promise<Result> {
  const me = await currentUser()
  if (!me) return { error: 'You are signed out. Sign in and try again.' }
  let go: string | void
  try {
    go = await work(me)
  } catch (e) {
    if (e instanceof Rule) return { error: e.message }
    console.error(e)
    return { error: 'That did not go through, so nothing changed. Check your connection and try again.' }
  }
  after(deliverPush)
  revalidatePath('/', 'layout')
  if (go) redirect(go)
  return { ok }
}

async function photo(fd: FormData, me: Me, clubId: string) {
  const f = fd.get('photo')
  return f instanceof File && f.size ? clubs.savePhoto(me.id, clubId, Buffer.from(await f.arrayBuffer())) : null
}

// Accounts
export async function signOut() { await endSession(); redirect('/') }
export async function startDemo(): Promise<Result> {
  let made
  try {
    made = await createDemo(await ipHash())
    await startSession(made.asha)
  } catch (e) {
    if (e instanceof Rule) return { error: e.message }
    console.error(e)
    return { error: 'The practice club could not start. Wait a few seconds and try again.' }
  }
  redirect(`/demo/${made.code}`)
}
export async function becomeDemoPerson(_: Result, fd: FormData): Promise<Result> {
  const person = (await demoPeople(s(fd, 'code'))).find((p) => p.id === s(fd, 'user'))
  if (!person) return { error: 'This practice club has ended. Start a new one from the front page.' }
  // Switching person on one phone takes a moment, so keep the code that is being carried across alive.
  const carried = /^\/h\/([0-9A-Z]{6})$/.exec(s(fd, 'next'))?.[1]
  if (carried) await q("update handovers h set expires_at = now() + interval '60 seconds' from items i where i.id = h.item_id and i.club_id = $1 and h.code = $2 and h.status = 'offered'", [person.club_id, carried])
  await startSession(person.id)
  redirect(safePath(s(fd, 'next')) === '/' ? `/c/${person.club_id}` : safePath(s(fd, 'next')))
}

// Handover
export const offer = async (_: Result, fd: FormData) => run(async (me) => `/handover/${await custody.offer(me.id, s(fd, 'item'), s(fd, 'to') === 'store')}`)
export const scan = async (_: Result, fd: FormData) => run(async (me) => `/handover/${await custody.scan(me.id, s(fd, 'code'))}`)
export const refreshCode = async (id: string) => run(async (me) => { await custody.refreshCode(me.id, id) })
export const accept = async (_: Result, fd: FormData) => run(async (me) => {
  const id = s(fd, 'id')
  const [h] = isId(id) ? await q('select i.club_id, i.parts from handovers h join items i on i.id = h.item_id where h.id = $1 and h.to_user = $2', [id, me.id]) : []
  if (!h) throw new Rule('That handover does not exist.')
  const present = new Set(fd.getAll('part'))
  const condition = s(fd, 'condition') as custody.Inspection['condition']
  await custody.accept(me.id, id, { condition, missing: h.parts.filter((p: string) => !present.has(p)), note: s(fd, 'note'), photoId: await photo(fd, me, h.club_id) })
})
export const refuse = async (_: Result, fd: FormData) => run((me) => custody.refuse(me.id, s(fd, 'id'), s(fd, 'reason')))
export const cancelHandover = async (_: Result, fd: FormData) => run(async (me) => { await custody.cancelHandover(me.id, s(fd, 'id')); return safePath(s(fd, 'next')) })

// It changed hands without a signature
export const fileClaim = async (_: Result, fd: FormData) => run(async (me) => {
  await custody.fileClaim(me.id, s(fd, 'item'), { gaveTo: s(fd, 'to') || undefined, haveIt: s(fd, 'have') === 'yes', happenedAt: ist(s(fd, 'at')), note: s(fd, 'note') })
}, 'Reported. We asked them to confirm.')
export const answerClaim = async (_: Result, fd: FormData) => run((me) => custody.answerClaim(me.id, s(fd, 'id'), s(fd, 'answer') === 'yes'))
export const stillHave = async (_: Result, fd: FormData) => run((me) => custody.stillHave(me.id, s(fd, 'item')))
export const withdrawClaim = async (_: Result, fd: FormData) => run((me) => custody.withdrawClaim(me.id, s(fd, 'id')))
export const ruleOnClaim = async (_: Result, fd: FormData) => run((me) => custody.ruleOnClaim(me.id, s(fd, 'id'), s(fd, 'answer') === 'yes', s(fd, 'reason')))
export const managerMove = async (_: Result, fd: FormData) => run((me) => custody.managerMove(me.id, s(fd, 'item'), s(fd, 'to') === 'store' ? null : s(fd, 'to'), s(fd, 'reason')), 'Recorded. Everyone affected was told.')

// Problems
export const reportDamage = async (_: Result, fd: FormData) => run(async (me) => {
  const [i] = isId(s(fd, 'item')) ? await q('select club_id from items where id = $1', [s(fd, 'item')]) : []
  if (!i) throw new Rule('That item does not exist.')
  await custody.reportDamage(me.id, s(fd, 'item'), s(fd, 'note'), await photo(fd, me, i.club_id))
}, 'Reported.')
export const replyToIssue = async (_: Result, fd: FormData) => run((me) => custody.replyToIssue(me.id, s(fd, 'id'), s(fd, 'reply')))
export const resolveIssue = async (_: Result, fd: FormData) => run((me) => custody.resolveIssue(me.id, s(fd, 'id'), s(fd, 'how')))
export const setItemStatus = async (_: Result, fd: FormData) => run(async (me) => {
  const status = s(fd, 'status')
  if (status !== 'active' && status !== 'missing' && status !== 'retired') throw new Rule('Choose what happened.')
  await custody.setItemStatus(me.id, s(fd, 'item'), status, s(fd, 'note'))
})

// Bookings
export const makeBooking = async (_: Result, fd: FormData) => run(async (me) => { await book(me.id, s(fd, 'item'), ist(s(fd, 'from')), ist(s(fd, 'until'))) }, 'Booked.')
export const cancelMyBooking = async (_: Result, fd: FormData) => run((me) => cancelBooking(me.id, s(fd, 'id'), s(fd, 'reason')))
export const excuse = async (_: Result, fd: FormData) => run((me) => excuseNoShow(me.id, s(fd, 'id')))

// Clubs
export const createClub = async (_: Result, fd: FormData) => run(async (me) => {
  if (!me.email) throw new Rule('Practice people cannot start real clubs. Sign in with your college account.')
  return `/c/${await clubs.createClub(me.id, s(fd, 'name'))}/manage`
})
export const joinClub = async (_: Result, fd: FormData) => run(async (me) => {
  if (!me.email) throw new Rule('Practice people cannot join real clubs. Sign in with your college account.')
  return `/c/${await clubs.joinClub(me.id, s(fd, 'invite'))}`
})
export const addItem = async (_: Result, fd: FormData) => run(async (me) => { await clubs.addItem(me.id, s(fd, 'club'), s(fd, 'name'), s(fd, 'parts')) }, 'Added to the store.')
export const setRole = async (_: Result, fd: FormData) => run((me) => clubs.setRole(me.id, s(fd, 'club'), s(fd, 'user'), s(fd, 'role') as 'member' | 'manager'))
export const removeMember = async (_: Result, fd: FormData) => run((me) => clubs.removeMember(me.id, s(fd, 'club'), s(fd, 'user')))
export const startCheck = async (_: Result, fd: FormData) => run((me) => clubs.startCheck(me.id, s(fd, 'club')), 'Asked everyone who has gear.')
export const newInvite = async (_: Result, fd: FormData) => run((me) => clubs.newInvite(me.id, s(fd, 'club')), 'New link ready. The old one stopped working.')

// Inbox and phone alerts
export async function markRead() {
  const me = await currentUser()
  if (me) await q('update notices set read_at = now() where user_id = $1 and read_at is null', [me.id])
}
export async function savePush(sub: { endpoint?: string; keys?: { p256dh?: string; auth?: string } }): Promise<Result> {
  return run(async (me) => {
    const { endpoint, keys } = sub ?? {}
    // Only real push services: this address is later called from our server.
    const host = URL.canParse(endpoint ?? '') ? new URL(endpoint!) : null
    if (!host || host.protocol !== 'https:' || !/(^|\.)(googleapis\.com|push\.apple\.com|mozilla\.com|notify\.windows\.com)$/.test(host.hostname) || !keys?.p256dh || !keys.auth)
      throw new Rule('This browser cannot receive alerts.')
    await q('insert into push_subs (endpoint, user_id, p256dh, auth) values ($1,$2,$3,$4) on conflict (endpoint) do update set user_id = $2, p256dh = $3, auth = $4', [endpoint, me.id, keys.p256dh, keys.auth])
  }, 'Alerts are on for this phone.')
}

export async function race(clubId: string, kind: 'scan' | 'book'): Promise<{ results?: RaceResult[]; error?: string }> {
  const me = await currentUser()
  if (!me) return { error: 'You are signed out.' }
  try { return { results: await runRace(me.id, clubId, kind === 'book' ? 'book' : 'scan') } }
  catch (e) { if (e instanceof Rule) return { error: e.message }; throw e }
}
