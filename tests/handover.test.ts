import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { database, good, holder, hours, open, pass, refuses, world } from './helpers.ts'
import { q } from '../lib/db.ts'
import * as C from '../lib/custody.ts'
import { removeMember, setRole } from '../lib/clubs.ts'

let stop: () => Promise<void>
before(async () => { stop = await database(5441) })
after(() => stop())

test('responsibility moves only on accept', async () => {
  const w = await world(); const cam = await w.item(w.asha)
  const h = await open(w.asha, cam)
  assert.equal(await holder(cam), w.asha)
  await C.scan(w.bala, h.code)
  assert.equal(await holder(cam), w.asha, 'scanning alone moves nothing')
  await C.accept(w.bala, h.id, good)
  assert.equal(await holder(cam), w.bala)
})

test('20 rounds: many people scan at once, exactly one wins', async () => {
  const w = await world()
  const crowd = [w.bala, w.chitra, w.dev, ...(await Promise.all(['P', 'Q', 'R', 'S', 'T'].map((n) => w.person(n))))]
  for (let round = 0; round < 20; round++) {
    const cam = await w.item(w.asha)
    const h = await open(w.asha, cam)
    const results = await Promise.allSettled(crowd.map((u) => C.scan(u, h.code).then(() => u)))
    const winners = results.filter((r) => r.status === 'fulfilled')
    assert.equal(winners.length, 1)
    for (const r of results) if (r.status === 'rejected') assert.match(r.reason.message, /scanned first/)
    await C.accept((winners[0] as any).value, h.id, good)
    assert.equal(await holder(cam), (winners[0] as any).value)
  }
})

test('accept, cancel and manager override at the same instant leave one holder', async () => {
  const w = await world()
  for (let round = 0; round < 20; round++) {
    const cam = await w.item(w.asha)
    const h = await open(w.asha, cam)
    await C.scan(w.bala, h.code)
    await Promise.allSettled([
      C.accept(w.bala, h.id, good), C.cancelHandover(w.asha, h.id), C.managerMove(w.dev, cam, null, 'Collected by hand'),
    ])
    const rows = await q('select holder_id from custody where item_id = $1 and ended_at is null', [cam])
    assert.equal(rows.length, 1)
    const [{ bad }] = await q(`select count(*)::int as bad from custody a join custody b on a.item_id = b.item_id and a.id < b.id
      and tstzrange(a.started_at,a.ended_at) && tstzrange(b.started_at,b.ended_at) where a.item_id = $1`, [cam])
    assert.equal(bad, 0, 'turns never overlap')
  }
})

test('retrying accept is safe, even in parallel', async () => {
  const w = await world(); const cam = await w.item(w.asha)
  const h = await open(w.asha, cam)
  await C.scan(w.bala, h.code)
  await Promise.all(Array.from({ length: 6 }, () => C.accept(w.bala, h.id, { condition: 'damaged', missing: ['Lens cap'], note: 'Scratch' })))
  assert.equal((await q('select 1 from custody where item_id = $1', [cam])).length, 2)
  assert.equal((await q('select 1 from issues where item_id = $1', [cam])).length, 2, 'one damage, one missing part')
})

test('codes: expired, rotated, own, wrong', async () => {
  const w = await world(); const cam = await w.item(w.asha)
  const h = await open(w.asha, cam)
  await refuses(C.scan(w.asha, h.code), /cannot accept your own/)
  await refuses(C.scan(w.bala, 'ZZZZZZ'), /not valid/)
  await C.refreshCode(w.asha, h.id)
  await refuses(C.scan(w.bala, h.code), /not valid/)
  const fresh = await C.codeOf(h.id)
  await q("update handovers set expires_at = now() - interval '1 second' where id = $1", [h.id])
  await refuses(C.scan(w.bala, fresh), /expired/)
  await C.refreshCode(w.asha, h.id)
  await C.scan(w.bala, (await C.codeOf(h.id)).toLowerCase())
})

test('inspection window runs out', async () => {
  const w = await world(); const cam = await w.item(w.asha)
  const h = await open(w.asha, cam)
  await C.scan(w.bala, h.code)
  await q("update handovers set expires_at = now() - interval '1 second' where id = $1", [h.id])
  await refuses(C.accept(w.bala, h.id, good), /ran out/)
  assert.equal(await holder(cam), w.asha)
  const again = await open(w.asha, cam)
  await C.scan(w.chitra, again.code)
})

test('refusing leaves the giver responsible', async () => {
  const w = await world(); const cam = await w.item(w.asha)
  const h = await open(w.asha, cam)
  await C.scan(w.bala, h.code)
  await refuses(C.refuse(w.bala, h.id, ' '), /reason/i)
  await C.refuse(w.bala, h.id, 'Lens is cracked')
  assert.equal(await holder(cam), w.asha)
  assert.match((await q('select body from notices where user_id = $1', [w.asha]))[0].body, /still responsible/)
})

test('outsiders cannot scan, offer or override', async () => {
  const w = await world(); const other = await world(); const cam = await w.item(w.asha)
  const h = await open(w.asha, cam)
  await refuses(C.scan(other.bala, h.code), /Only members/)
  await refuses(C.managerMove(other.dev, cam, null, 'x'), /Only members/)
  await refuses(C.managerMove(w.bala, cam, null, 'x'), /Only a manager/)
  await refuses(C.offer(w.bala, cam, false), /Only Asha/)
  await refuses(C.managerMove(w.dev, cam, other.bala, 'x'), /no longer a member/)
})

test('store: manager hands out, only a manager can receive a return', async () => {
  const w = await world(); const cam = await w.item(null)
  await refuses(C.offer(w.asha, cam, false), /Only a manager/)
  await pass(w.dev, w.asha, cam)
  assert.equal(await holder(cam), w.asha)
  const h = await open(w.asha, cam, true)
  await refuses(C.scan(w.bala, h.code), /manager has to scan/)
  await C.scan(w.dev, h.code)
  await C.accept(w.dev, h.id, good)
  assert.equal(await holder(cam), null)
})

test('missing part stays with whoever lost it, not the next person', async () => {
  const w = await world(); const cam = await w.item(w.asha)
  await pass(w.asha, w.bala, cam, { condition: 'good', missing: ['Lens cap'] })
  await pass(w.bala, w.chitra, cam, { condition: 'good', missing: ['Lens cap'] })
  const rows = await q('select t.holder_id from issues i join custody t on t.id = i.custody_id where i.item_id = $1', [cam])
  assert.deepEqual(rows.map((r) => r.holder_id), [w.asha])
})

test('damage found within the hour counts against the turn before, later against your own', async () => {
  const w = await world(); const cam = await w.item(w.asha)
  await pass(w.asha, w.bala, cam)
  await C.reportDamage(w.bala, cam, 'Autofocus is dead', null)
  const old = await w.item(w.asha)
  await C.reportDamage(w.asha, old, 'Dropped it', null)
  const rows = await q('select t.holder_id, i.after_acceptance as late from issues i join custody t on t.id = i.custody_id where i.item_id = any($1) order by i.created_at', [[cam, old]])
  assert.deepEqual(rows, [{ holder_id: w.asha, late: true }, { holder_id: w.asha, late: false }])
})

test('trapped giver: silence never moves it, a manager can after 24 hours', async () => {
  const w = await world(); const cam = await w.item(w.asha)
  const claim = await C.fileClaim(w.asha, cam, { gaveTo: w.bala, happenedAt: hours(-1) })
  assert.equal(await holder(cam), w.asha)
  await refuses(C.offer(w.asha, cam, false), /already gave this away/)
  await refuses(C.ruleOnClaim(w.dev, claim, true, 'Seen with Bala'), /24 hours/)
  await q("update claims set created_at = now() - interval '25 hours' where id = $1", [claim])
  await refuses(C.ruleOnClaim(w.chitra, claim, true, 'x'), /Only a manager/)
  await C.ruleOnClaim(w.dev, claim, true, 'Seen with Bala')
  assert.equal(await holder(cam), w.bala)
  assert.equal((await q('select how from custody where item_id = $1 and ended_at is null', [cam]))[0].how, 'manager')
})

test('claim: confirm, deny, and no judging your own dispute', async () => {
  const w = await world()
  const a = await w.item(w.asha)
  await C.answerClaim(w.bala, await C.fileClaim(w.asha, a, { gaveTo: w.bala, happenedAt: hours(-1) }), true)
  assert.equal(await holder(a), w.bala)

  const b = await w.item(w.asha)
  const against = await C.fileClaim(w.asha, b, { gaveTo: w.dev, happenedAt: hours(-1) })
  await refuses(C.answerClaim(w.chitra, against, true), /other person/)
  await C.answerClaim(w.dev, against, false)
  await refuses(C.ruleOnClaim(w.dev, against, false, 'No'), /another manager/)
  await refuses(C.managerMove(w.dev, b, null, 'No'), /another manager/)
  await C.ruleOnClaim(w.esha, against, false, 'Not seen with Dev')
  assert.equal(await holder(b), w.asha)

  const s = await w.item(w.asha)
  const left = await C.fileClaim(w.asha, s, { gaveTo: 'store', happenedAt: hours(-1) })
  await refuses(C.answerClaim(w.bala, left, true), /other person/)
  await C.answerClaim(w.dev, left, true)
  assert.equal(await holder(s), null)
})

test('a stranger saying "I have it" does not freeze the item, and the holder can confirm', async () => {
  const w = await world(); const cam = await w.item(w.asha)
  const claim = await C.fileClaim(w.bala, cam, { haveIt: true, happenedAt: hours(-1) })
  await open(w.asha, cam) // still allowed
  await C.answerClaim(w.asha, claim, true)
  assert.equal(await holder(cam), w.bala)
  await refuses(C.fileClaim(w.asha, cam, { haveIt: true, happenedAt: hours(-9) }), /before/)
  await refuses(C.fileClaim(w.asha, cam, { haveIt: true, happenedAt: hours(2) }), /already passed/)
})

test('missing item cannot be handed over and tells the next bookers', async () => {
  const w = await world(); const cam = await w.item(w.asha)
  await q("insert into bookings (item_id, user_id, during) values ($1,$2,tstzrange(now() + interval '1 day', now() + interval '2 days'))", [cam, w.chitra])
  await C.setItemStatus(w.asha, cam, 'missing', 'Left on the bus')
  await refuses(C.offer(w.asha, cam, false), /missing/)
  assert.equal(await holder(cam), w.asha, 'last holder stays on record')
  assert.equal((await q('select 1 from notices where user_id = $1', [w.chitra])).length, 1)
})

test('members: holders and the last manager cannot leave, even at once', async () => {
  const w = await world(); await w.item(w.asha)
  await refuses(removeMember(w.dev, w.club, w.asha), /still responsible/)
  const both = await Promise.allSettled([setRole(w.dev, w.club, w.esha, 'member'), setRole(w.esha, w.club, w.dev, 'member')])
  assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1)
  for (let i = 0; i < 10; i++) {
    const v = await world(); const cam = await v.item(v.asha); const h = await open(v.asha, cam)
    await C.scan(v.bala, h.code)
    await Promise.allSettled([C.accept(v.bala, h.id, good), removeMember(v.dev, v.club, v.bala)])
    const [row] = await q('select t.holder_id, m.active from custody t join members m on m.user_id = t.holder_id where t.item_id = $1 and t.ended_at is null', [cam])
    assert.ok(row.active, 'the holder is always an active member')
  }
})

test('the database itself refuses two holders and edited history', async () => {
  const w = await world(); const cam = await w.item(w.asha)
  await assert.rejects(q("insert into custody (item_id, holder_id, how) values ($1,$2,'signed')", [cam, w.bala]), /one_holder_at_a_time/)
  await pass(w.asha, w.bala, cam)
  await assert.rejects(q("update events set note = 'edited' where item_id = $1", [cam]), /history cannot be changed/)
  await assert.rejects(q('delete from events where item_id = $1', [cam]), /history cannot be changed/)
})
