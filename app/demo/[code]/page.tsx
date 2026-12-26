import QRCode from 'qrcode'
import Link from 'next/link'
import { currentUser, origin, safePath } from '@/lib/auth.ts'
import { ABOUT, demoPeople } from '@/lib/demo.ts'
import { becomeDemoPerson } from '../../actions'
import { ActionForm, Copy, StartDemo } from '../../ui/client'
import { Shell, Tape } from '../../ui/parts'

export default async function Demo({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<{ next?: string }> }) {
  const { code } = await params
  const next = safePath((await searchParams).next)
  const [people, me] = await Promise.all([demoPeople(code), currentUser()])
  if (!people.length) return <Shell><h1>This practice club has ended</h1><p>Practice clubs last two days.</p><StartDemo /></Shell>
  const url = `${await origin()}/demo/${code}`
  return (
    <Shell>
      <h1>Who do you want to be?</h1>
      <p>This practice club is yours alone. Switch person any time from the bar at the top.</p>
      <ul className="people">
        {people.map((p) => (
          <li key={p.id}><Tape name={p.name} /><span>{ABOUT[p.name]}{me?.id === p.id && ' (you now)'}</span>
            <ActionForm action={becomeDemoPerson} submit={`Be ${p.name}`} hidden={{ code, user: p.id, next }} /></li>
        ))}
      </ul>
      <section className="panel">
        <h2>Try this first</h2>
        <ol>
          <li>As Asha, open the camera kit and hand it over.</li>
          <li>Scan the code with a second phone, or switch to Bala and type it.</li>
          <li>Mark the lens cap missing and accept. Asha is cleared, and the cap stays on her record.</li>
          <li>As Dev, settle who has the gimbal.</li>
        </ol>
        <p><Link href={`/c/${people[0].club_id}/race`}>See what happens when everyone taps at once</Link></p>
      </section>
      <section className="panel two">
        <div><h2>Use a second phone</h2><p>Scan this to join the same practice club as someone else.</p><Copy value={url} label="Copy link" /></div>
        <div className="qr small" role="img" aria-label="Code to join this practice club" dangerouslySetInnerHTML={{ __html: await QRCode.toString(url, { type: 'svg', margin: 1 }) }} />
      </section>
    </Shell>
  )
}
