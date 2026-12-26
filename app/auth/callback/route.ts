import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { emailAllowed, googleReady, origin, safePath, startSession } from '@/lib/auth.ts'
import { q } from '@/lib/db.ts'

export async function GET(req: Request) {
  const base = await origin()
  const fail = (why: string) => NextResponse.redirect(`${base}/?problem=${why}`)
  const jar = await cookies()
  let saved: { state?: string; next?: string } = {}
  try { saved = JSON.parse(jar.get('baton_oauth')?.value ?? '{}') } catch { /* treated as missing */ }
  jar.delete('baton_oauth')
  const params = new URL(req.url).searchParams
  if (!googleReady() || !saved.state || params.get('state') !== saved.state || !params.get('code')) return fail('signin')
  try {
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({
        code: params.get('code')!, client_id: process.env.GOOGLE_CLIENT_ID!, client_secret: process.env.GOOGLE_CLIENT_SECRET!,
        redirect_uri: `${base}/auth/callback`, grant_type: 'authorization_code',
      }),
    })
    if (!r.ok) return fail('signin')
    // The token comes straight from Google over TLS, so its signature needs no separate check (OpenID Connect Core 3.1.3.7).
    const { id_token } = await r.json()
    const who = JSON.parse(Buffer.from(id_token.split('.')[1], 'base64url').toString())
    if (who.aud !== process.env.GOOGLE_CLIENT_ID || !who.email_verified) return fail('signin')
    if (!emailAllowed(who.email)) return fail('domain')
    const [user] = await q('insert into users (name, email) values ($1,$2) on conflict (email) do update set email = excluded.email returning id',
      [String(who.name || who.email.split('@')[0]).slice(0, 60), who.email.toLowerCase()])
    await startSession(user.id)
  } catch (e) {
    console.error('sign-in failed', e)
    return fail('signin')
  }
  return NextResponse.redirect(base + safePath(saved.next))
}
