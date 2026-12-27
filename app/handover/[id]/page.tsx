import Link from 'next/link'
import QRCode from 'qrcode'
import { origin, requireUser } from '@/lib/auth.ts'
import { when } from '@/lib/log.ts'
import { clubFor, handoverView } from '@/lib/queries.ts'
import * as act from '../../actions'
import { ActionForm, Inspect, Live } from '../../ui/client'
import { Lost, Shell, Tape } from '../../ui/parts'

export default async function Handover({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const me = await requireUser(`/handover/${id}`)
  const h = await handoverView(me.id, id)
  if (!h) return <Lost what="We cannot find that handover" />
  const club = await clubFor(me.id, h.club_id)
  const giving = h.created_by === me.id
  const back = `/i/${h.sticker}`
  const left = Math.max(0, Math.round((+h.expires_at - Date.now()) / 1000))
  const live = <Live id={h.id} state={`${h.status}:${h.to_user ?? ''}`} rotate={giving && (h.status === 'offered' || h.status === 'claimed')} left={h.status === 'claimed' ? left + 9 : left} />
  const again = <ActionForm action={act.offer} submit="Show a new code" tone="big" hidden={{ item: h.item_id, to: h.to_store ? 'store' : 'person' }} />

  if (h.status === 'accepted')
    return (
      <div className="cleared"><Shell club={club}>
        <div className="swap"><Tape name={h.holder_id ? h.giver : null} tone="off" /><Tape name={h.to_store ? null : h.receiver} tone="on" /></div>
        <h1>{giving ? (h.holder_id ? 'You are no longer responsible' : 'Handed out') : h.to_store ? 'Received for the store' : 'It is on you now'}</h1>
        <p>{giving ? `${h.receiver} checked the ${h.item} and accepted it${h.to_store ? ' for the store' : ''}.` : h.to_store ? `${h.giver} is cleared.` : `You accepted the ${h.item}. When you pass it on, make sure the next person scans.`}</p>
        <Link className="btn big" href={back}>See the {h.item}</Link>
      </Shell></div>
    )

  if (['refused', 'cancelled', 'expired'].includes(h.status) || (h.status === 'claimed' && !h.live))
    return (
      <Shell club={club}>
        <h1>{h.status === 'refused' ? (giving ? `${h.receiver} did not accept it` : 'You did not accept it') : h.status === 'cancelled' ? 'This handover was cancelled' : 'Time ran out'}</h1>
        {h.status === 'refused' && <p>Reason: {h.note}</p>}
        <p>{giving ? (h.holder_id ? `Nothing changed hands. The ${h.item} is still on you, so keep it with you.` : `The ${h.item} is still in the store.`) : `You are not responsible for the ${h.item}. Leave it with ${h.giver}.`}</p>
        {giving && h.status !== 'cancelled' && again}
        <Link className="btn quiet" href={back}>Back to the {h.item}</Link>
      </Shell>
    )

  if (giving)
    return (
      <Shell club={club}>
        {h.status === 'offered' ? <>
          <h1>{h.to_store ? 'Ask a manager to scan this' : 'Ask them to scan this'}</h1>
          <div className="qr" role="img" aria-label={`Handover code ${h.code}`} dangerouslySetInnerHTML={{ __html: await QRCode.toString(`${await origin()}/h/${h.code}`, { type: 'svg', margin: 2 }) }} />
          <p className="typed">or they type <b>{h.code.slice(0, 3)} {h.code.slice(3)}</b></p>
          {h.is_demo && <p className="note">No second phone? <Link href={`/demo/${h.invite_code}?next=${encodeURIComponent(`/h/${h.code}`)}`}>Switch to the other person and scan it</Link>.</p>}
        </> : <>
          <h1>{h.receiver} is checking the {h.item}</h1>
          <p>Not the person in front of you? Cancel now.</p>
        </>}
        <p className="hold">{h.holder_id ? 'Do not let go until this screen turns green.' : 'It stays on the store until they accept.'}</p>
        {live}
        <ActionForm action={act.cancelHandover} submit="Cancel handover" tone="quiet" hidden={{ id: h.id, next: back }} />
      </Shell>
    )

  const due = h.to_store ? null : h.my_booking_ends ?? h.due_at
  return (
    <Shell club={club}>
      <h1>Check the {h.item}</h1>
      <p>It is still on {h.holder_id ? h.giver : 'the store'}. Accept only after you have looked at it{h.to_store ? '' : ': from then on it is on you'}.</p>
      {due && <p className={due < new Date() ? 'error' : 'note'}>{due < new Date() ? `It was already due back ${when(due)}. If you accept, returning it is on you.` : `You will need to return it by ${when(due)}.`}</p>}
      {!h.to_store && h.next_who && <p className="note">{h.next_who} has booked it from {when(h.next_from)}.</p>}
      {h.known_damage.length > 0 && <p className="note">Already reported, not on you: {h.known_damage.join('; ')}</p>}
      <ActionForm action={act.accept} submit={h.to_store ? 'Accept for the store' : 'Accept, it is on me'} tone="big go" hidden={{ id: h.id }}>{h.before_photo && <figure className="before"><img src={`/api/photo/${h.before_photo}`} alt={`The ${h.item} when ${h.holder_id ? h.giver : 'the store'} received it`} /><figcaption>How it looked when {h.holder_id ? h.giver : 'the store'} received it. Compare it with what is in front of you.</figcaption></figure>}<Inspect before={!!h.before_photo} parts={h.parts} known={h.known_missing} /></ActionForm>
      <details><summary>Do not accept</summary><ActionForm action={act.refuse} submit="Do not accept" tone="danger" hidden={{ id: h.id }}><label className="field">Why not?<input name="reason" required maxLength={300} /></label></ActionForm></details>
      {live}
    </Shell>
  )
}
