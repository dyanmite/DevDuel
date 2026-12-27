import Link from 'next/link'
import { origin, requireUser } from '@/lib/auth.ts'
import { clubFor, gear, manageData } from '@/lib/queries.ts'
import * as act from '../../../actions'
import { ActionForm, Copy } from '../../../ui/client'
import { Lost, Shell } from '../../../ui/parts'

export default async function Manage({ params }: { params: Promise<{ club: string }> }) {
  const { club: id } = await params
  const me = await requireUser(`/c/${id}/manage`)
  const club = await clubFor(me.id, id)
  if (club?.role !== 'manager') return <Lost what="Only managers can open this page" />
  const [{ people, claims, issues }, rows] = await Promise.all([manageData(id), gear(id)])
  const unanswered = rows.filter((r) => r.waiting)
  const invite = `${await origin()}/${club.is_demo ? 'demo' : 'join'}/${club.invite_code}`
  return (
    <Shell club={club}>
      <h1>Manage {club.name}</h1>
      {people.filter((p) => p.role === 'manager').length === 1 && (
        <p className="note">Add a second manager. A manager cannot settle a dispute they are part of. {people.length > 1
          ? <>Choose someone you trust in the <a href="#people">People list</a> below and make them a manager.</>
          : <>You are the only member, so invite someone first from the <a href="#people">People list</a> below.</>}</p>
      )}
      <section><h2>Needs a decision</h2>
        {claims.length + issues.length === 0 && <p>Nothing right now.</p>}
        <ul className="list">
          {claims.map((k) => <li key={k.id} className="new"><Link href={`/i/${k.sticker}`}><b>Who has the {k.item}?</b><span>{k.from_name} or {k.to_name ?? 'the store'}{k.status === 'denied' ? '. They disagree' : '. Waiting for an answer'}</span></Link></li>)}
          {issues.map((s) => <li key={s.id}><Link href={`/i/${s.sticker}`}><b>{s.item}: {s.kind === 'missing_part' ? `${s.part} is missing` : s.note}</b><span>Noted at the end of {s.against ? `${s.against}'s turn` : 'its time in the store'}</span></Link></li>)}
        </ul></section>
      <section><h2>Gear check</h2>
        <p>Asks everyone who has gear if they still have it. It catches things passed on without a scan.</p>
        {unanswered.length > 0 && <><p>No answer yet:</p><ul className="list">{unanswered.map((r) => <li key={r.id}><Link href={`/i/${r.sticker}`}><b>{r.name}</b><span>Recorded with {r.holder}</span></Link></li>)}</ul></>}
        <ActionForm action={act.startCheck} submit="Check all gear" tone="quiet" hidden={{ club: id }} /></section>
      <section><h2>Add gear</h2>
        <ActionForm action={act.addItem} submit="Add to the store" hidden={{ club: id }}>
          <label className="field">Name<input name="name" required minLength={2} maxLength={80} placeholder="Canon R50 camera kit" /></label>
          <label className="field">Parts to check at every handover (optional, one per line)<textarea name="parts" rows={4} placeholder={'Camera body\nLens cap\nBattery'} /></label>
        </ActionForm>
        <Link href={`/c/${id}/stickers`}>Print stickers for your gear</Link></section>
      <section id="people"><h2>People</h2>
        <p>Share this link in your club&apos;s WhatsApp group. Anyone with the link can join after signing in with Google, so share it only there.</p>
        <div className="row"><Copy value={invite} label="Copy invite link" /><a className="btn quiet" href={`https://wa.me/?text=${encodeURIComponent(`Join ${club.name} on Baton to borrow gear: ${invite}`)}`} target="_blank" rel="noreferrer">Share on WhatsApp</a>
          {!club.is_demo && <ActionForm action={act.newInvite} submit="Make a new link" tone="quiet" confirm="The current link will stop working. Continue?" hidden={{ club: id }} />}</div>
        <ul className="list">{people.map((p) => (
          <li key={p.id}><div><b>{p.name}{p.id === me.id && ' (you)'}</b><span>{p.role === 'manager' ? 'Manager' : 'Member'}{p.holding > 0 && `, has ${p.holding} ${p.holding === 1 ? 'item' : 'items'}`}</span></div>
            <details><summary>Change</summary><div className="row">
              <ActionForm action={act.setRole} submit={p.role === 'manager' ? 'Make a member' : 'Make a manager'} tone="quiet" hidden={{ club: id, user: p.id, role: p.role === 'manager' ? 'member' : 'manager' }} />
              <ActionForm action={act.removeMember} submit="Remove" tone="danger" confirm={`Remove ${p.name} from the club?`} hidden={{ club: id, user: p.id }} /></div></details></li>
        ))}</ul></section>
    </Shell>
  )
}
