import Link from 'next/link'
import type { ReactNode } from 'react'
import { currentUser } from '@/lib/auth.ts'
import { clubsOf, unread, type Club } from '@/lib/queries.ts'

/** The strip of tape with a name on it: whoever is written here is responsible. */
export const Tape = ({ name, tone = '' }: { name: string | null; tone?: string }) => (
  <span className={`tape ${name ? '' : 'store'} ${tone}`}><span>{name ?? 'Club store'}</span></span>
)

export async function Shell({ club, children }: { club?: Club | null; children: ReactNode }) {
  const me = await currentUser()
  const [count, all] = me ? await Promise.all([unread(me.id), clubsOf(me.id)]) : [0, []]
  return (
    <>
      {club?.is_demo && me && (
        <div className="demo"><span>Practice club. You are <b>{me.name}</b>.</span> <Link href={`/demo/${club.invite_code}`}>Switch person</Link></div>
      )}
      <header>
        <Link href={club ? `/c/${club.id}` : '/'} className="logo">Baton</Link>
        {me && (
          <nav aria-label="Main">
            {club && <Link href={`/c/${club.id}`}>Gear</Link>}
            <Link href="/inbox">Inbox{count > 0 && <b className="count" aria-label={`${count} unread`}>{count > 99 ? '99+' : count}</b>}</Link>
            {club?.role === 'manager' && <Link href={`/c/${club.id}/manage`}>Manage</Link>}
            {all.length > 1 && <Link href="/?all=1">Clubs</Link>}
          </nav>
        )}
      </header>
      <main>{children}</main>
    </>
  )
}

export const Lost = ({ what }: { what: string }) => (
  <Shell><h1>{what}</h1><p>It may have been removed, or it belongs to a club you are not in. If someone sent you here, ask them for the club&apos;s invite link.</p><Link className="btn" href="/">Go to my clubs</Link></Shell>
)

/** For datetime-local inputs, in India time. */
export const localInput = (d: Date) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 16)
