import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { database, good, hours, open, pass, refuses, world } from './helpers.ts'
import { q } from '../lib/db.ts'
import * as C from '../lib/custody.ts'
import { savePhoto, startCheck } from '../lib/clubs.ts'
import { gear, handoverView, itemPage, photoFor } from '../lib/queries.ts'
import { sweepAll } from '../lib/sweep.ts'
import { migrate } from '../scripts/migrate.ts'

let stop: () => Promise<void>
before(async () => { stop = await database(5444) })
after(() => stop())

const waiting = async (club: string) => (await gear(club)).filter((r) => r.waiting).map((r) => r.id).sort()

test('gear check: asks each holder once, and only holders can answer', async () => {
  const w = await world()
  await w.item() // in the store: nobody to ask
  await refuses(startCheck(w.dev, w.club), /Nobody has any gear/)
  const [a, b, c] = [await w.item(w.asha), await w.item(w.asha), await w.item(w.bala)]
  await refuses(startCheck(w.asha, w.club), /Only a manager/)
  const both = await Promise.allSettled([startCheck(w.dev, w.club), startCheck(w.esha, w.club)])
  assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1, 'two managers at once ask once')
  assert.deepEqual(await waiting(w.club), [a, b, c].sort())
  const asked = await q("select user_id from notices where club_id = $1 and body like 'Gear check%'", [w.club])
  assert.deepEqual(asked.map((n) => n.user_id).sort(), [w.asha, w.bala].sort(), 'one message each, not one per item')

  await refuses(C.stillHave(w.bala, a), /someone else has this/)
  await Promise.all([C.stillHave(w.asha, a), C.stillHave(w.asha, a)])
  assert.equal((await q("select 1 from events where item_id = $1 and kind = 'still_have'", [a])).length, 1, 'a double tap is one answer')
  assert.deepEqual(await waiting(w.club), [b, c].sort())
})

test('gear check: a new holder or a report of giving it away also settles the question', async () => {
  const w = await world()
  const [passed, given] = [await w.item(w.asha), await w.item(w.asha)]
  await startCheck(w.dev, w.club)
  await pass(w.asha, w.bala, passed)
  await C.fileClaim(w.asha, given, { gaveTo: w.chitra, happenedAt: hours(-1) })
  assert.deepEqual(await waiting(w.club), [])
  await refuses(C.stillHave(w.asha, given), /Withdraw that report/)
  await q("update clubs set check_at = check_at - interval '2 days' where id = $1", [w.club])
  await startCheck(w.dev, w.club)
  assert.deepEqual(await waiting(w.club), [passed], 'the next check asks again')
})

test('"I left it in the store" cannot be used to dodge checks: a manager can reject it', async () => {
  const w = await world(); const cam = await w.item(w.asha)
  const claim = await C.fileClaim(w.asha, cam, { gaveTo: 'store', happenedAt: hours(-1) })
  await C.answerClaim(w.dev, claim, false)
  await C.ruleOnClaim(w.dev, claim, false, 'Not on the shelf')
  await startCheck(w.dev, w.club)
  assert.deepEqual(await waiting(w.club), [cam])
})

test('before photo: shown to the person inspecting, only from the handover that began this turn', async () => {
  const w = await world(); const cam = await w.item(w.asha)
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0xff, 0xd9])
  const first = await savePhoto(w.bala, w.club, jpeg)
  await pass(w.asha, w.bala, cam, { ...good, photoId: first } as any)

  const h = await open(w.bala, cam)
  assert.equal(await photoFor(w.chitra, first), null, 'not before scanning')
  await C.scan(w.chitra, h.code)
  await C.cancelHandover(w.bala, h.id)
  assert.equal(await photoFor(w.chitra, first), null, 'the wrong person scanned: they lose sight of it')
  Object.assign(h, await open(w.bala, cam))
  await C.scan(w.chitra, h.code)
  assert.equal((await handoverView(w.chitra, h.id)).before_photo, first)
  assert.ok(await photoFor(w.chitra, first))
  await C.accept(w.chitra, h.id, { condition: 'damaged', missing: [], note: 'Cracked screen' })
  const page = await itemPage(w.dev, (await q('select sticker from items where id = $1', [cam]))[0].sticker)
  assert.equal(page!.issues[0].before_photo, first, 'the manager can compare')
  await q("update photos set created_at = now() - interval '181 days' where id = $1", [first])
  await sweepAll()
  assert.ok(await photoFor(w.dev, first), 'kept while the damage is still open')

  const later = await open(w.chitra, cam) // Chitra took no photo, so there is nothing fair to compare with
  assert.equal((await handoverView(w.chitra, later.id)).before_photo, null)
  await C.managerMove(w.dev, cam, w.asha, 'Collected by hand')
  assert.equal((await handoverView(w.asha, (await open(w.asha, cam)).id)).before_photo, null)
})

test('changes can be applied again to a database that already has data', async () => {
  const w = await world(); await w.item(w.asha)
  await q('alter table clubs drop column check_at; alter table custody drop column seen_at; alter table handovers drop column before_photo')
  assert.equal(await migrate(process.env.DATABASE_URL!), 'schema up to date')
  assert.equal(await migrate(process.env.DATABASE_URL!), 'schema up to date')
  assert.equal((await gear(w.club)).length, 1)
})
