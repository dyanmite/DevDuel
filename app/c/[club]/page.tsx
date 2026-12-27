import Link from 'next/link'
import { requireUser } from '@/lib/auth.ts'
import { when } from '@/lib/log.ts'
import { clubFor, gear, myBookings, type Row } from '@/lib/queries.ts'
import { sweep } from '@/lib/sweep.ts'
import { scan, stillHave } from '../../actions'
import { ActionForm } from '../../ui/client'
import { Lost, Shell, Tape } from '../../ui/parts'

const state = (r: Row) => {
  if (r.status === 'missing') return { text: 'Missing', tone: 'bad' }
  if (r.contested) return { text: 'Being sorted out', tone: 'bad' }
  if (r.holder_id && r.due_at && r.due_at < new Date()) return { text: `Overdue since ${when(r.due_at)}`, tone: 'bad' }
  if (r.holder_id && r.due_at) return { text: `Due back ${when(r.due_at)}`, tone: '' }
  if (r.next_from) return { text: `${r.next_who} booked it from ${when(r.next_from)}`, tone: '' }
  return { text: 'Free', tone: 'free' }
}

const Gear = ({ rows }: { rows: Row[] }) => (
  <ul className="gear">{rows.map((r) => {
    const s = state(r)
    return (
      <li key={r.id}><Link href={`/i/${r.sticker}`}>
        <span className="what"><b>{r.name}</b><span className={`state ${s.tone}`}>{s.text}</span>{r.problems > 0 && <span className="state bad">{r.problems === 1 ? '1 known problem' : `${r.problems} known problems`}</span>}</span>
        <Tape name={r.holder} tone={r.contested || r.status === 'missing' ? 'torn' : ''} />
      </Link></li>
    )
  })}</ul>
)

export default async function ClubPage({ params, searchParams }: { params: Promise<{ club: string }>; searchParams: Promise<{ find?: string }> }) {
  const { club: id } = await params
  const { find = '' } = await searchParams
  const me = await requireUser(`/c/${id}`)
  const club = await clubFor(me.id, id)
  if (!club) return <Lost what="We cannot find that club" />
  await sweep(id).catch((e) => console.error('sweep failed', e)) // reminders must never block the page
  const [rows, booked] = await Promise.all([gear(id), myBookings(me.id, id)])
  const mine = rows.filter((r) => r.holder_id === me.id)
  const asked = mine.filter((r) => r.waiting)
  const rest = rows.filter((r) => r.holder_id !== me.id && `${r.name} ${r.holder ?? 'store'}`.toLowerCase().includes(find.toLowerCase()))
  return (
    <Shell club={club}>
      <h1>{club.name}</h1>
      {asked.length > 0 && <section className="panel alert">
        <h2>Gear check: do you still have these?</h2>
        {asked.map((r) => <div key={r.id} className="row">
          <ActionForm action={stillHave} submit={`Yes, I have the ${r.name}`} hidden={{ item: r.id }} />
          <Link className="btn quiet" href={`/i/${r.sticker}`}>No, someone else does</Link>
        </div>)}
      </section>}
      <section>
        <h2>On you</h2>
        {mine.length ? <Gear rows={mine} /> : <p>Nothing. You are not responsible for any gear.</p>}
      </section>
      <section className="panel">
        <h2>Someone is handing you something?</h2>
        <p>Point your phone camera at their code, or type it here.</p>
        <ActionForm action={scan} submit="Check the item">
          <label className="field">Their code<input name="code" className="code" required maxLength={9} autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="6 letters and numbers" /></label>
        </ActionForm>
      </section>
      {booked.length > 0 && <section><h2>Your bookings</h2><ul className="list">{booked.map((b) => <li key={b.id}><Link href={`/i/${b.sticker}`}><b>{b.name}</b><span>{when(b.starts)} to {when(b.ends)}</span></Link></li>)}</ul></section>}
      <section>
        <h2>Everything else</h2>
        {rows.length > 8 && <form className="find" role="search"><input type="search" name="find" defaultValue={find} aria-label="Find gear or a person" placeholder="Find gear or a person" /><button className="btn quiet">Find</button></form>}
        {rest.length ? <Gear rows={rest} /> : <p>{find ? `Nothing matches "${find}".` : club.role === 'manager' ? <>No gear yet. <Link href={`/c/${id}/manage`}>Add your first item</Link>.</> : 'No gear yet. A manager can add it.'}</p>}
      </section>
    </Shell>
  )
}
