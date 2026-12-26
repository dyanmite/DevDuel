import { currentUser } from '@/lib/auth.ts'
import { handoverView } from '@/lib/queries.ts'

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const me = await currentUser()
  const h = me && (await handoverView(me.id, (await params).id))
  return h ? Response.json({ state: `${h.status}:${h.to_user ?? ''}` }) : new Response('Not found', { status: 404 })
}
