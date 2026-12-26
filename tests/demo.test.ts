import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { database, refuses, world } from './helpers.ts'
import { q } from '../lib/db.ts'
import { cleanUp, createDemo, demoPeople, runRace } from '../lib/demo.ts'
import { gear, itemPage, photoFor } from '../lib/queries.ts'
import { joinClub, savePhoto } from '../lib/clubs.ts'
import { sweep } from '../lib/sweep.ts'

let stop: () => Promise<void>
before(async () => { stop = await database(5443) })
after(() => stop())

test('a practice club works, races have one winner, and it is private', async () => {
  const a = await createDemo('ip-a'); const b = await createDemo('ip-b')
  const [people, others] = [await demoPeople(a.code), await demoPeople(b.code)]
  assert.equal(people.length, 5)
  await sweep(people[0].club_id)
  for (const kind of ['scan', 'book'] as const)
    for (let i = 0; i < 5; i++) assert.equal((await runRace(a.asha, people[0].club_id, kind)).filter((r) => r.won).length, 1)
  await refuses(runRace(others[0].id, people[0].club_id, 'scan'), /practice club/)
  const rows = await gear(people[0].club_id)
  assert.equal(rows.length, 6, 'race cameras do not clutter the list')
  assert.equal(await itemPage(others[0].id, rows[0].sticker), null)
  await refuses(joinClub(others[0].id, a.code), /no longer works/)
})

test('old practice clubs disappear completely; real ones are never touched', async () => {
  const w = await world(); await w.item(w.asha)
  const old = await createDemo('ip-c')
  const [{ club_id }] = await demoPeople(old.code)
  await runRace(old.asha, club_id, 'scan')
  await q("update clubs set created_at = now() - interval '3 days' where id = $1", [club_id])
  await cleanUp()
  assert.equal((await q('select 1 from clubs where id = $1', [club_id])).length, 0)
  assert.equal((await q('select 1 from users where id = $1', [old.asha])).length, 0)
  assert.equal((await q('select 1 from clubs where id = $1', [w.club])).length, 1)
  assert.equal((await q('select 1 from users where id = $1', [w.asha])).length, 1)
})

test('one network cannot create endless practice clubs', async () => {
  for (let i = 0; i < 20; i++) await createDemo('ip-d')
  await refuses(createDemo('ip-d'), /Try again in an hour/)
})

test('photos: only real JPEGs, only for people involved', async () => {
  const w = await world(); const other = await world()
  await refuses(savePhoto(w.asha, w.club, Buffer.from('<svg onload=alert(1)>')), /JPEG/)
  await refuses(savePhoto(other.asha, w.club, Buffer.from([0xff, 0xd8, 0xff, 1])), /Could not save/)
  const id = await savePhoto(w.asha, w.club, Buffer.from([0xff, 0xd8, 0xff, 1]))
  assert.ok(await photoFor(w.asha, id)); assert.ok(await photoFor(w.dev, id))
  assert.equal(await photoFor(w.bala, id), null)
  assert.equal(await photoFor(other.dev, id), null)
})
