import { redirect } from 'next/navigation'
import Link from 'next/link'
import { currentUser, googleReady, safePath } from '@/lib/auth.ts'
import { clubsOf } from '@/lib/queries.ts'
import { createClub, signOut } from './actions'
import { ActionForm, StartDemo } from './ui/client'
import { Shell, Tape } from './ui/parts'

const PROBLEMS: Record<string, string> = {
  domain: 'Use your college Google account. Personal accounts are not accepted.',
  signin: 'Sign-in did not finish. Please try again.',
  setup: 'College sign-in is not switched on for this copy of Baton.',
}

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { next, problem, all } = await searchParams
  const me = await currentUser()
  if (me) {
    const clubs = await clubsOf(me.id)
    if (clubs.length === 1 && !all) redirect(`/c/${clubs[0].id}`)
    return (
      <Shell>
        <h1>Your clubs</h1>
        {clubs.length === 0 && <p>You are not in a club yet. Open the invite link your club shared, or start a club below.</p>}
        <ul className="list">{clubs.map((c) => <li key={c.id}><Link href={`/c/${c.id}`}><b>{c.name}</b><span>{c.role === 'manager' ? 'You manage this club' : 'Member'}</span></Link></li>)}</ul>
        {me.email && <details><summary>Start a club</summary><ActionForm action={createClub} submit="Start club"><label className="field">Club name<input name="name" required minLength={2} maxLength={60} /></label></ActionForm></details>}
        <form action={signOut}><button className="btn quiet">Sign out</button></form>
      </Shell>
    )
  }
  return (
    <Shell>
      <section className="hero">
        <h1>Who has the camera?</h1>
        <div className="relay" aria-label="The sheet says Asha. She gave it to Bala, who gave it to Chitra.">
          <Tape name="Asha" tone="gone" /><Tape name="Bala" tone="gone" /><Tape name="Chitra" />
        </div>
        <p className="lead">The sheet still says Asha. Baton keeps the name right: when gear changes hands, the next person scans, checks it and accepts. Until they do, it is still on you.</p>
        {problem && <p className="error" role="alert">{PROBLEMS[problem] ?? PROBLEMS.signin}</p>}
        {next && !problem && <p className="note">Sign in to open that page.</p>}
        <StartDemo />
        <p className="hint">Opens a private practice club with five people you can switch between. No sign-up.</p>
        {googleReady() && <a className="btn quiet" href={`/auth/google?next=${encodeURIComponent(safePath(next))}`}>Sign in with your college Google account</a>}
      </section>
    </Shell>
  )
}
