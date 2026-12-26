import { createHash, randomBytes } from 'node:crypto'
import { cache } from 'react'
import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { q } from './db.ts'

const COOKIE = 'baton'
const DAYS = 30
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
export const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/' } as const

export type Me = { id: string; name: string; email: string | null }

export const currentUser = cache(async (): Promise<Me | null> => {
  const token = (await cookies()).get(COOKIE)?.value
  if (!token) return null
  const rows = await q<Me>('select u.id, u.name, u.email from sessions s join users u on u.id = s.user_id where s.token_hash = $1 and s.expires_at > now()', [hash(token)])
  return rows[0] ?? null
})

/** For pages. Sends signed-out people to the front page and brings them back afterwards. */
export async function requireUser(backTo: string): Promise<Me> {
  return (await currentUser()) ?? redirect(`/?next=${encodeURIComponent(backTo)}`)
}

export async function startSession(userId: string) {
  const jar = await cookies()
  const old = jar.get(COOKIE)?.value
  if (old) await q('delete from sessions where token_hash = $1', [hash(old)])
  const token = randomBytes(32).toString('base64url')
  await q('insert into sessions (token_hash, user_id, expires_at) values ($1,$2, now() + make_interval(days => $3))', [hash(token), userId, DAYS])
  jar.set(COOKIE, token, { ...cookieOptions, maxAge: DAYS * 86400 })
}

export async function endSession() {
  const jar = await cookies()
  const token = jar.get(COOKIE)?.value
  if (token) await q('delete from sessions where token_hash = $1', [hash(token)])
  jar.delete(COOKIE)
}

/** Only paths on this site, never another host. */
export const safePath = (p: unknown) => (typeof p === 'string' && /^\/(?![/\\])[^\\\s]*$/.test(p) ? p : '/')

export async function origin() {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, '')
  const h = await headers()
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'localhost:3000'
  return `${h.get('x-forwarded-proto') ?? (/^(localhost|127\.|192\.168\.|10\.)/.test(host) ? 'http' : 'https')}://${host}`
}

export const ipHash = async () => hash(`${(await headers()).get('x-forwarded-for')?.split(',')[0].trim() ?? 'local'}|baton`).slice(0, 24)

export const googleReady = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.ALLOWED_EMAIL_DOMAINS)

export function emailAllowed(email: string) {
  const domains = (process.env.ALLOWED_EMAIL_DOMAINS ?? '').toLowerCase().split(',').map((d) => d.trim()).filter(Boolean)
  return domains.includes('*') || domains.includes(email.toLowerCase().split('@').pop() ?? '')
}
