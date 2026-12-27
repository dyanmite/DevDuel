import Link from 'next/link'
import { origin, requireUser } from '@/lib/auth.ts'
import { when } from '@/lib/log.ts'
import { clubFor, itemPage } from '@/lib/queries.ts'
import * as act from '../../actions'
import { ActionForm, PhotoField } from '../../ui/client'
import { Lost, Shell, Tape, localInput } from '../../ui/parts'

type E = { kind: string; actor: string | null; subject: string | null }
const STORY: Record<string, (e: E) => string> = {
  added: (e) => (e.actor ? `${e.actor} added this to the store` : 'Added to the store'),
  moved_signed: (e) => (e.subject ? `${e.subject} checked it and accepted` : `${e.actor} received it for the store`),
  moved_late: (e) => `${e.actor} confirmed it later: ${e.subject ?? 'the store'} has it`,
  moved_manager: (e) => `${e.actor} recorded that ${e.subject ?? 'the store'} has it. Not signed`,
  refused: (e) => `${e.actor} did not accept it`,
  claimed_gave: (e) => `${e.actor} says they gave it to ${e.subject}`,
  claimed_left: (e) => `${e.actor} says they left it in the store`,
  claimed_have: (e) => `${e.actor} says they have it`,
  still_have: (e) => `${e.actor} confirmed they still have it`,
  claim_denied: (e) => `${e.actor} says that did not happen`,
  claim_withdrawn: (e) => `${e.actor} withdrew the report`,
  claim_rejected: (e) => `${e.actor} decided it is still with ${e.subject}`,
  damage_after: (e) => `${e.actor} found damage after accepting`,
  damage_own: (e) => `${e.actor} reported damage`,
  issue_reply: (e) => `${e.actor} replied`,
  issue_resolved: (e) => `${e.actor} closed a problem`,
  missing: (e) => `${e.actor} marked it missing`,
  found: (e) => `${e.actor} marked it found`,
  retired: (e) => `${e.actor} retired it`,
  booked: (e) => `${e.actor} booked it`,
  booking_cancelled: (e) => `${e.actor} cancelled ${e.subject === e.actor ? 'their' : `${e.subject}'s`} booking`,
  no_show: (e) => `${e.subject} did not collect it, so the slot was released`,
  no_show_excused: (e) => `${e.actor} excused ${e.subject}`,
}

export default async function ItemPage({ params, searchParams }: { params: Promise<{ sticker: string }>; searchParams: Promise<{ scan?: string }> }) {
  const { sticker } = await params
  const scanned = (await searchParams).scan === '1' // came from the printed sticker, so the item is probably in their hands
  const me = await requireUser(`/i/${sticker}${scanned ? '?scan=1' : ''}`)
  const page = await itemPage(me.id, sticker)
  if (!page) return <Lost what="We cannot find that item" />
  const { item, manager, bookings, claims, issues, people, history } = page
  const club = await clubFor(me.id, item.club_id)
  const mine = item.holder_id === me.id
  const contested = claims.find((k) => k.filed_by === k.from_user)
  const overdue = item.due_at && item.due_at < new Date()
  const active = item.status === 'active'
  const waiting = mine && item.waiting
  const canClaim = !mine && item.holder_id && item.status !== 'retired' && !claims.some((k) => k.to_user === me.id)
  const now = new Date()
  const soon = new Date(Math.ceil(now.getTime() / 3_600_000) * 3_600_000)
  const others = people.filter((p) => p.id !== me.id)
  const live = bookings.filter((b) => b.status !== 'no_show')
  const nudge = `https://wa.me/?text=${encodeURIComponent(`Hi, do you still have the ${item.name}? ${await origin()}/i/${item.sticker}`)}`
  const who = (name = 'to') => <label className="field">Who has it now?<select name={name} required defaultValue=""><option value="" disabled>Choose</option><option value="store">The club store</option>{(name === 'to' && manager ? people : others).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>

  const iHaveIt = <ActionForm action={act.fileClaim} submit="I have it now" hidden={{ item: item.id, have: 'yes' }}>
    <label className="field">Since when?<input type="datetime-local" name="at" required defaultValue={localInput(now)} max={localInput(now)} /></label></ActionForm>

  return (
    <Shell club={club}>
      <div className="itemhead"><h1>{item.name}</h1><Tape name={item.holder} tone={contested || !active ? 'torn' : ''} /></div>
      {item.status === 'retired' ? <p className="note">This item is retired.</p>
        : item.status === 'missing' ? <p className="error">Marked missing. {item.holder ? `${item.holder} had it last.` : 'It was last in the store.'}</p>
        : contested ? <p className="error">{contested.from_name} says {contested.to_name ? `they gave this to ${contested.to_name}` : 'they left this in the store'}, but nobody has confirmed it. {contested.from_name} stays on the record until it is settled, with reminders paused.</p>
        : item.holder ? <p className={overdue ? 'error' : ''}>{mine ? 'You are' : `${item.holder} is`} responsible for this since {when(item.started_at)}. {item.due_at && (overdue ? `It was due back ${when(item.due_at)}.` : `Due back ${when(item.due_at)}.`)}</p>
        : <p>In the store{live.length ? '' : ' and free'}.{!manager && ' Meet a manager to collect it.'}</p>}

      {waiting && <section className="panel alert"><h2>Gear check: do you still have this?</h2>
        <ActionForm action={act.stillHave} submit="Yes, I still have it" hidden={{ item: item.id }} />
        <p>If not, say who has it under &quot;I already gave it away without scanning&quot; below.</p></section>}
      {scanned && canClaim && <section className="panel alert"><h2>Is this in your hands?</h2>
        <p>The record says {item.holder} has it. If you have it now, tell us and {item.holder} will be asked to confirm.</p>
        {iHaveIt}</section>}
      {scanned && active && !item.holder_id && !manager && <p className="note">If you are taking this, ask a manager to hand it to you, so the record is right.</p>}

      {claims.map((k) => {
        const givers = k.filed_by === k.from_user
        const canAnswer = givers ? (k.to_user ? k.to_user === me.id : manager && k.from_user !== me.id) : k.from_user === me.id
        const canRule = manager && ![k.from_user, k.to_user].includes(me.id) && (k.status === 'denied' || (k.to_user && k.waited))
        return (
          <section key={k.id} className="panel alert">
            <h2>{givers ? (k.to_name ? `Did ${k.from_name} give this to ${k.to_name}?` : `Did ${k.from_name} leave this in the store?`) : `Does ${k.to_name} have this now?`}</h2>
            <p>{givers ? k.from_name : k.to_name} says it changed hands on {when(k.happened_at)}, and told us on {when(k.created_at)}.{k.note && ` "${k.note}"`} {k.status === 'denied' && 'The other person says it did not happen.'}</p>
            {canAnswer && <div className="row">
              <ActionForm action={act.answerClaim} submit={givers ? (k.to_user ? 'Yes, I have it' : 'Yes, it is in the store') : `Yes, ${k.to_name} has it`} hidden={{ id: k.id, answer: 'yes' }} />
              {k.status === 'open' && <ActionForm action={act.answerClaim} submit="No, that is wrong" tone="quiet" hidden={{ id: k.id, answer: 'no' }} />}
            </div>}
            {k.filed_by === me.id && <ActionForm action={act.withdrawClaim} submit="Withdraw this report" tone="quiet" hidden={{ id: k.id }} />}
            {canRule && <>
              <p>{k.status === 'open' ? `${givers ? k.to_name : k.from_name} has not answered for a day, so you can decide.` : 'They disagree, so you decide.'} Both will see your reason.</p>
              <div className="row">
                {[['yes', `${k.to_name} has it`], ['no', `${k.from_name} still has it`]].filter(([answer]) => k.to_user || answer === 'no').map(([answer, label]) => (
                  <ActionForm key={answer} action={act.ruleOnClaim} submit={label} hidden={{ id: k.id, answer }}><label className="field">Reason<input name="reason" required maxLength={300} /></label></ActionForm>
                ))}
              </div></>}
            {manager && !canAnswer && !canRule && k.filed_by !== me.id && <p className="hint">{[k.from_user, k.to_user].includes(me.id) ? 'You are part of this, so another manager has to decide.' : 'A manager can decide after a day of silence, or as soon as they disagree.'}</p>}
          </section>
        )
      })}

      {active && !contested && (mine || (!item.holder_id && manager)) && (
        <section className="row">
          <ActionForm action={act.offer} submit={mine ? 'Hand it to someone' : 'Hand it out'} tone="big" hidden={{ item: item.id, to: 'person' }} />
          {mine && <ActionForm action={act.offer} submit="Return to the store" tone="big quiet" hidden={{ item: item.id, to: 'store' }} />}
        </section>
      )}
      {item.holder_id && !mine && active && <a className="btn quiet" href={nudge} target="_blank" rel="noreferrer">Ask about it on WhatsApp</a>}

      {issues.length > 0 && <section><h2>Known problems</h2>
        {issues.map((s) => (
          <div key={s.id} className="panel">
            <p><b>{s.kind === 'missing_part' ? `${s.part} is missing` : s.note}</b></p>
            <p>Noted by {s.reporter} on {when(s.created_at)}, at the end of {s.against_name ? `${s.against_name}'s turn` : 'its time in the store'}{s.after_acceptance && '. Reported after accepting, so it is less certain'}.</p>
            {s.reply && <p>{s.against_name} replied: &quot;{s.reply}&quot;</p>}
            {s.photo_id && (manager || [s.against, s.reported_by].includes(me.id)) && <a href={`/api/photo/${s.photo_id}`} target="_blank">See the photo</a>}
            {s.before_photo && (manager || [s.against, s.reported_by].includes(me.id)) && <p><a href={`/api/photo/${s.before_photo}`} target="_blank">See how it looked when that turn began</a></p>}
            {s.against === me.id && !s.reply && s.fresh && <details><summary>Give your side</summary><ActionForm action={act.replyToIssue} submit="Send reply" hidden={{ id: s.id }}><label className="field">Your reply<textarea name="reply" required maxLength={300} rows={2} /></label></ActionForm></details>}
            {manager && s.against !== me.id && <details><summary>Close this problem</summary><ActionForm action={act.resolveIssue} submit="Close problem" hidden={{ id: s.id }}><label className="field">What was done?<input name="how" required maxLength={300} placeholder="Bought a new lens cap" /></label></ActionForm></details>}
          </div>
        ))}</section>}

      {active && <section><h2>Bookings</h2>
        {bookings.length === 0 && <p>No bookings yet.</p>}
        <ul className="list">{bookings.map((b) => (
          <li key={b.id}><div><b>{b.user_id === me.id ? 'You' : b.name}</b><span>{when(b.starts)} to {when(b.ends)}{b.status === 'collected' && ', collected'}{b.status === 'no_show' && ', not collected'}</span></div>
            {b.status === 'booked' && b.user_id === me.id && <ActionForm action={act.cancelMyBooking} submit="Cancel" tone="quiet" hidden={{ id: b.id }} />}
            {b.status === 'booked' && b.user_id !== me.id && manager && <details><summary>Cancel</summary><ActionForm action={act.cancelMyBooking} submit="Cancel booking" tone="quiet" hidden={{ id: b.id }}><label className="field">Reason<input name="reason" required maxLength={300} /></label></ActionForm></details>}
            {b.status === 'no_show' && manager && b.user_id !== me.id && <ActionForm action={act.excuse} submit="Excuse" tone="quiet" hidden={{ id: b.id }} />}
          </li>))}</ul>
        <details><summary>Book a time</summary>
          <ActionForm action={act.makeBooking} submit="Book" hidden={{ item: item.id }}>
            <label className="field">From<input type="datetime-local" name="from" required defaultValue={localInput(soon)} min={localInput(now)} /></label>
            <label className="field">Until<input type="datetime-local" name="until" required defaultValue={localInput(new Date(+soon + 7_200_000))} min={localInput(now)} /></label>
            <p className="hint">Up to 3 days. If it is in the store and you do not collect it within 30 minutes, the slot is released.</p>
          </ActionForm>
        </details></section>}

      {item.status !== 'retired' && <section><h2>Something else?</h2>
        {mine && active && !contested && <details open={waiting}><summary>I already gave it away without scanning</summary>
          <p>They will be asked to confirm. You stay on the record until they do, or a manager decides.</p>
          <ActionForm action={act.fileClaim} submit="Report it" hidden={{ item: item.id }}>{who()}
            <label className="field">When?<input type="datetime-local" name="at" required defaultValue={localInput(now)} max={localInput(now)} /></label>
            <label className="field">Anything that helps (optional)<input name="note" maxLength={300} /></label></ActionForm></details>}
        {canClaim && !scanned && <details><summary>I have this right now</summary>
          <p>{item.holder} will be asked to confirm.</p>
          {iHaveIt}</details>}
        {mine && active && <details><summary>It is damaged</summary><ActionForm action={act.reportDamage} submit="Report damage" hidden={{ item: item.id }}>
          <label className="field">What is wrong?<textarea name="note" required maxLength={300} rows={2} /></label><PhotoField label="Photo (optional)" /></ActionForm></details>}
        {(mine || manager) && <details><summary>{active ? 'It is missing' : 'It has been found'}</summary><ActionForm action={act.setItemStatus} submit={active ? 'Mark missing' : 'Mark found'} hidden={{ item: item.id, status: active ? 'missing' : 'active' }}>
          <label className="field">What happened?<input name="note" required maxLength={300} /></label></ActionForm></details>}
        {manager && active && <details><summary>Correct who has it</summary><p>For when nobody can scan. It is recorded as your decision, not as signed, and everyone affected is told.</p>
          <ActionForm action={act.managerMove} submit="Correct the record" hidden={{ item: item.id }}>{who()}<label className="field">Reason<input name="reason" required maxLength={300} /></label></ActionForm></details>}
        {manager && <details><summary>Retire this item</summary><ActionForm action={act.setItemStatus} submit="Retire for good" tone="danger" confirm="Retire this item? It cannot be brought back." hidden={{ item: item.id, status: 'retired' }}>
          <label className="field">Reason<input name="note" required maxLength={300} /></label></ActionForm></details>}
        {!mine && !manager && !item.holder_id && <p>If something is wrong with this record, tell a manager.</p>}
      </section>}

      <section><h2>History</h2>
        {history.length ? <ol className="trail">{history.map((e) => <li key={e.id} className={e.kind.startsWith('moved') ? 'moved' : ''}><b>{(STORY[e.kind] ?? (() => e.kind))(e as E)}</b>{e.note && <span>{e.note}</span>}<time dateTime={new Date(e.at).toISOString()}>{when(e.at)}</time></li>)}</ol>
          : <p>Managers and people who have held this can see its history.</p>}
      </section>
      {club && <Link href={`/c/${club.id}`}>Back to all gear</Link>}
    </Shell>
  )
}
