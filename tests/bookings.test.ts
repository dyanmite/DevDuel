import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { database, holder, hours, pass, refuses, world } from './helpers.ts'
import { q } from '../lib/db.ts'
import * as C from '../lib/custody.ts'
import { book, cancelBooking, excuseNoShow } from '../lib/bookings.ts'
import { sweep } from '../lib/sweep.ts'

let stop: () => Promise<void>
before(async () => { stop = await database(5442) })
after(() => stop())

const put = async (item: string, user: string, fromH: number, toH: number, status = 'booked') =>
  (await q('insert into bookings (item_id, user_id, during, status) values ($1,$2,tstzrange($3,$4),$5) returning id', [item, user, hours(fromH), hours(toH), status]))[0].id as string
const statusOf = async (id: string) => (await q('select status from bookings where id = $1', [id]))[0].status
const notes = async (user: string) => (await q('select body from notices where user_id = $1 order by created_at', [user])).map((r) => r.body)

test('20 rounds: same slot at the same moment, one booking', async () => {
  const w = await world()
  for (let i = 0; i < 20; i++) {
    const cam = await w.item()
    const people = await Promise.all(['A', 'B', 'C'].map((n) => w.person(n + i)))
    const r = await Promise.allSettled(people.map((u) => book(u, cam, hours(1), hours(3))))
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1)
  }
})

test('the database refuses overlap by itself; touching slots are fine', async () => {
  const w = await world(); const cam = await w.item()
  const t = [1, 3, 5].map(hours)
  await book(w.asha, cam, t[0], t[1])
  await book(w.bala, cam, t[1], t[2])
  await assert.rejects(put(cam, w.chitra, 2, 4), /no_double_booking/)
})

test('limits: 3 active even when booked at once, length, past, overdue, no-shows', async () => {
  const w = await world()
  const items = await Promise.all(Array.from({ length: 6 }, () => w.item()))
  const r = await Promise.allSettled(items.map((i) => book(w.asha, i, hours(1), hours(3))))
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 3)
  await refuses(book(w.bala, items[0], hours(5), hours(100)), /3 days/)
  await refuses(book(w.bala, items[0], hours(-2), hours(1)), /passed/)
  await refuses(book(w.bala, items[0], new Date('x'), hours(1)), /Choose/)

  const late = await w.item(w.bala)
  await q("update custody set due_at = now() - interval '1 hour' where item_id = $1", [late])
  await refuses(book(w.bala, items[0], hours(10), hours(12)), /overdue/)
  await C.fileClaim(w.bala, late, { gaveTo: w.chitra, happenedAt: hours(-1) })
  await book(w.bala, items[0], hours(10), hours(12)) // paused while contested

  const shows = [await put(items[0], w.chitra, -50, -49, 'no_show'), await put(items[0], w.chitra, -40, -39, 'no_show'), await put(items[0], w.chitra, -30, -29, 'no_show')]
  await refuses(book(w.chitra, items[0], hours(20), hours(22)), /missed 3/)
  await refuses(excuseNoShow(w.chitra, shows[0]), /manager/)
  await excuseNoShow(w.dev, shows[0])
  await book(w.chitra, items[0], hours(20), hours(22))
})

test('no-show releases the slot, unless the item was not there', async () => {
  const w = await world()
  const here = await w.item(null); const away = await w.item(w.asha)
  const [a, b, c] = [await put(here, w.bala, -1, 3), await put(away, w.bala, -1, 3), await put(away, w.chitra, -4, -2)]
  await Promise.all([sweep(w.club), sweep(w.club), sweep(w.club)])
  assert.deepEqual([await statusOf(a), await statusOf(b), await statusOf(c)], ['no_show', 'booked', 'unavailable'])
  assert.equal((await notes(w.bala)).filter((n) => /released/.test(n)).length, 1)
  await book(w.chitra, here, hours(0), hours(2))
})

test('collecting uses the booking for the deadline; handing on does not extend it', async () => {
  const w = await world(); const cam = await w.item(null)
  const b = await put(cam, w.asha, -0.2, 4)
  await pass(w.dev, w.asha, cam)
  assert.equal(await statusOf(b), 'collected')
  const due = async () => +(await q('select due_at from custody where item_id = $1 and ended_at is null', [cam]))[0].due_at
  const first = await due()
  assert.ok(Math.abs(first - +hours(4)) < 60_000)
  await pass(w.asha, w.bala, cam)
  assert.equal(await due(), first)
  assert.equal(await statusOf(b), 'done')
})

test('without a booking the loan ends before the next booking', async () => {
  const w = await world(); const cam = await w.item(null)
  await put(cam, w.chitra, 6, 8)
  await pass(w.dev, w.asha, cam)
  const [{ due_at }] = await q('select due_at from custody where item_id = $1 and ended_at is null', [cam])
  assert.ok(Math.abs(+due_at - +hours(6)) < 60_000)
})

test('reminders: once each, reach the next booker and managers, pause while contested', async () => {
  const w = await world(); const cam = await w.item(w.asha)
  await q("update custody set due_at = now() - interval '26 hours' where item_id = $1", [cam])
  await put(cam, w.bala, 3, 5)
  await sweep(w.club); await sweep(w.club)
  assert.equal((await notes(w.asha)).filter((n) => /overdue/.test(n)).length, 1)
  assert.equal((await notes(w.bala)).filter((n) => /late coming back/.test(n)).length, 1)
  assert.equal((await notes(w.dev)).filter((n) => /has not returned/.test(n)).length, 1)

  const other = await w.item(w.chitra)
  await q("update custody set due_at = now() - interval '2 hours' where item_id = $1", [other])
  await C.fileClaim(w.chitra, other, { gaveTo: 'store', happenedAt: hours(-3) })
  await sweep(w.club)
  assert.equal((await notes(w.chitra)).length, 0)
})

test('your own next booking extends your turn', async () => {
  const w = await world(); const cam = await w.item(w.asha)
  const b = await put(cam, w.asha, -0.1, 9)
  await sweep(w.club)
  assert.equal(await statusOf(b), 'collected')
  const [{ due_at }] = await q('select due_at from custody where item_id = $1 and ended_at is null', [cam])
  assert.ok(Math.abs(+due_at - +hours(9)) < 60_000)
})

test('silent reports reach managers after a day', async () => {
  const w = await world(); const cam = await w.item(w.asha)
  const id = await C.fileClaim(w.asha, cam, { gaveTo: w.bala, happenedAt: hours(-1) })
  await q("update claims set created_at = now() - interval '25 hours' where id = $1", [id])
  await sweep(w.club); await sweep(w.club)
  assert.equal((await notes(w.esha)).filter((n) => /Nobody answered/.test(n)).length, 1)
  assert.equal(await holder(cam), w.asha)
})

test('cancelling: own, manager with a reason, nobody else', async () => {
  const w = await world(); const cam = await w.item()
  const id = await book(w.asha, cam, hours(1), hours(2))
  await refuses(cancelBooking(w.bala, id, ''), /Only the person/)
  await refuses(cancelBooking(w.dev, id, ''), /reason/i)
  await cancelBooking(w.dev, id, 'Needed for the fest')
  assert.match((await notes(w.asha))[0], /Needed for the fest/)
  await book(w.bala, cam, hours(1), hours(2))
})
