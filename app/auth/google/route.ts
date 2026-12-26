import { randomBytes } from 'node:crypto'
import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { cookieOptions, googleReady, origin, safePath } from '@/lib/auth.ts'

export async function GET(req: Request) {
  if (!googleReady()) return NextResponse.redirect(`${await origin()}/?problem=setup`)
  const state = randomBytes(16).toString('base64url')
  const next = safePath(new URL(req.url).searchParams.get('next'))
  ;(await cookies()).set('baton_oauth', JSON.stringify({ state, next }), { ...cookieOptions, maxAge: 600 })
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  url.search = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!, redirect_uri: `${await origin()}/auth/callback`,
    response_type: 'code', scope: 'openid email profile', state, prompt: 'select_account',
  }).toString()
  return NextResponse.redirect(url)
}
