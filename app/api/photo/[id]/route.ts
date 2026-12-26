import { currentUser } from '@/lib/auth.ts'
import { photoFor } from '@/lib/queries.ts'

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const me = await currentUser()
  const bytes = me && (await photoFor(me.id, (await params).id))
  if (!bytes) return new Response('Not found', { status: 404 })
  return new Response(new Uint8Array(bytes), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=3600' } })
}
