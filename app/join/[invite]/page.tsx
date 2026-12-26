import { requireUser } from '@/lib/auth.ts'
import { q } from '@/lib/db.ts'
import { joinClub } from '../../actions'
import { ActionForm } from '../../ui/client'
import { Shell } from '../../ui/parts'

export default async function Join({ params }: { params: Promise<{ invite: string }> }) {
  const { invite } = await params
  await requireUser(`/join/${invite}`)
  const [club] = await q('select name from clubs where invite_code = $1 and not is_demo', [invite.toUpperCase()])
  if (!club) return <Shell><h1>This invite link no longer works</h1><p>Ask a manager of the club for the current one.</p></Shell>
  return <Shell><h1>Join {club.name}?</h1><p>You will be able to see and book its gear. Other members will see your name on anything you hold.</p><ActionForm action={joinClub} submit="Join" tone="big" hidden={{ invite }} /></Shell>
}
