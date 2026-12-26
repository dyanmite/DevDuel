import { requireUser } from '@/lib/auth.ts'
import { clubFor } from '@/lib/queries.ts'
import { Race } from '../../../ui/client'
import { Lost, Shell } from '../../../ui/parts'

export default async function RacePage({ params }: { params: Promise<{ club: string }> }) {
  const { club: id } = await params
  const me = await requireUser(`/c/${id}/race`)
  const club = await clubFor(me.id, id)
  if (!club?.is_demo) return <Lost what="The race only runs in a practice club" />
  return (
    <Shell club={club}>
      <h1>What if everyone taps at once?</h1>
      <p>This sends real requests from four people at the same moment, through the same code the app uses. One person gets it. The others are told why they did not. Run it as often as you like.</p>
      <Race club={id} />
    </Shell>
  )
}
