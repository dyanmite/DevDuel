import webpush from 'web-push'
import { q } from './db.ts'

export const pushKey = () => process.env.VAPID_PUBLIC_KEY ?? ''

/** Sends unsent notices. Each is taken once; a failed push is not retried, because the inbox already has it. */
export async function deliverPush() {
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return
  const rows = await q(
    `with take as (select id from notices where pushed_at is null and created_at > now() - interval '1 day' order by created_at limit 50 for update skip locked),
     sent as (update notices n set pushed_at = now() from take where n.id = take.id returning n.*)
     select sent.body, sent.link, p.endpoint, p.p256dh, p.auth from sent join push_subs p on p.user_id = sent.user_id`)
  await Promise.allSettled(rows.map(async (r) => {
    try {
      await webpush.sendNotification({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }, JSON.stringify({ body: r.body, link: r.link }), {
        TTL: 86400, timeout: 5000,
        vapidDetails: { subject: process.env.VAPID_SUBJECT ?? 'https://example.com', publicKey: process.env.VAPID_PUBLIC_KEY!, privateKey: process.env.VAPID_PRIVATE_KEY! },
      })
    } catch (e: any) {
      if (e.statusCode === 404 || e.statusCode === 410) await q('delete from push_subs where endpoint = $1', [r.endpoint])
      else console.error('push failed', e.statusCode ?? e.message)
    }
  }))
}
