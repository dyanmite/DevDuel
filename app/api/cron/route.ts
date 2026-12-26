import { timingSafeEqual } from 'node:crypto'
import { cleanUp } from '@/lib/demo.ts'
import { deliverPush } from '@/lib/push.ts'
import { sweepAll } from '@/lib/sweep.ts'

export const maxDuration = 60
export async function GET(req: Request) {
  const want = Buffer.from(`Bearer ${process.env.CRON_SECRET ?? ''}`)
  const got = Buffer.from(req.headers.get('authorization') ?? '')
  if (!process.env.CRON_SECRET || want.length !== got.length || !timingSafeEqual(want, got)) return new Response('No', { status: 401 })
  await sweepAll()
  await cleanUp()
  await deliverPush()
  return Response.json({ ok: true })
}
