import Link from 'next/link'
import { requireUser } from '@/lib/auth.ts'
import { when } from '@/lib/log.ts'
import { pushKey } from '@/lib/push.ts'
import { clubsOf, inbox } from '@/lib/queries.ts'
import { MarkRead, PushButton } from '../ui/client'
import { Shell } from '../ui/parts'

export default async function Inbox() {
  const me = await requireUser('/inbox')
  const [notes, clubs] = await Promise.all([inbox(me.id), clubsOf(me.id)])
  return (
    <Shell club={clubs.length === 1 ? clubs[0] : null}>
      <h1>Inbox</h1><MarkRead /><PushButton publicKey={pushKey()} />
      {notes.length === 0 && <p>Nothing here yet. You will see it when someone hands you gear, needs an answer, or something is due.</p>}
      <ul className="list">{notes.map((n) => <li key={n.id} className={n.read_at ? '' : 'new'}><Link href={n.link}><b>{n.body}</b><span>{when(n.created_at)}</span></Link></li>)}</ul>
    </Shell>
  )
}
