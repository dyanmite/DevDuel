'use client'
import { startTransition, useActionState, useEffect, useRef, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { markRead, race, refreshCode, savePush, startDemo, type Result } from '../actions'
import type { RaceResult } from '@/lib/demo.ts'

type Action = (prev: Result, fd: FormData) => Promise<Result>

/** A form that keeps what you typed if something goes wrong, and says what went wrong next to the button. */
export function ActionForm({ action, submit, tone = '', hidden = {}, children, confirm, auto }: {
  action: Action; submit: string; tone?: string; hidden?: Record<string, string>; children?: ReactNode; confirm?: string; auto?: boolean
}) {
  const [state, dispatch, busy] = useActionState(action, {})
  const form = useRef<HTMLFormElement>(null)
  const sent = useRef(false)
  useEffect(() => { if (state.ok) form.current?.reset() }, [state])
  useEffect(() => { if (auto && !sent.current) { sent.current = true; form.current?.requestSubmit() } }, [auto])
  return (
    <form ref={form} action={dispatch} className="form" onSubmit={(e) => {
      e.preventDefault()
      if (busy || (confirm && !window.confirm(confirm))) return
      const fd = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter as HTMLElement | null)
      startTransition(() => dispatch(fd))
    }}>
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {children}
      {state.error && <p className="error" role="alert">{state.error}</p>}
      {state.ok && state.ok !== 'Done' && <p className="ok" role="status">{state.ok}</p>}
      <button className={`btn ${tone}`} disabled={busy}>{busy ? 'One moment' : submit}</button>
    </form>
  )
}

export function StartDemo() {
  return <ActionForm action={startDemo} submit="Try it with sample people" tone="big" />
}

/** Watches one handover. Refreshes the page when its state changes, and the code before it runs out. */
export function Live({ id, state, rotate, left }: { id: string; state: string; rotate: boolean; left: number }) {
  const router = useRouter()
  const [offline, setOffline] = useState(false)
  useEffect(() => {
    let stop = false
    let timer: ReturnType<typeof setTimeout>
    const check = async () => {
      if (!document.hidden) {
        try {
          const r = await fetch(`/api/handover/${id}`, { cache: 'no-store' })
          if (stop) return
          setOffline(!r.ok)
          if (r.ok && (await r.json()).state !== state) router.refresh()
        } catch { if (!stop) setOffline(true) }
      }
      if (!stop) timer = setTimeout(check, 1500)
    }
    timer = setTimeout(check, 1500)
    return () => { stop = true; clearTimeout(timer) }
  }, [id, state, router])
  useEffect(() => {
    if (!rotate) return
    const go = () => { if (!document.hidden) void refreshCode(id).then(() => router.refresh()) }
    const t = setTimeout(go, Math.max(left - 8, 0) * 1000)
    // The phone was locked for a while: get a new code as soon as it is looked at again.
    const back = () => { if (!document.hidden) go() }
    document.addEventListener('visibilitychange', back)
    return () => { clearTimeout(t); document.removeEventListener('visibilitychange', back) }
  }, [id, rotate, left, state, router])
  return offline ? <p className="error" role="alert">No connection. Nothing has changed hands until this screen says so.</p> : null
}

/** Shrinks the photo on the phone, which also strips its location data. */
export function PhotoField({ label }: { label: string }) {
  const [msg, setMsg] = useState('')
  return (
    <label className="field">{label}
      <input type="file" name="photo" accept="image/*" capture="environment" onChange={async (e) => {
        const input = e.currentTarget
        const file = input.files?.[0]
        if (!file) return setMsg('')
        try {
          const bmp = await createImageBitmap(file)
          for (const [side, quality] of [[1280, 0.75], [960, 0.6], [720, 0.5]]) {
            const k = Math.min(1, side / Math.max(bmp.width, bmp.height))
            const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) })
            canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height)
            const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', quality))
            if (!blob) break
            if (blob.size > 580_000) continue
            const dt = new DataTransfer()
            dt.items.add(new File([blob], 'photo.jpg', { type: 'image/jpeg' }))
            input.files = dt.files
            return setMsg('Photo ready')
          }
          throw new Error()
        } catch { input.value = ''; setMsg('That photo could not be read. Try taking it again.') }
      }} />
      {msg && <span className="hint" role="status">{msg}</span>}
    </label>
  )
}

/** Condition and parts. The note becomes required only when something is wrong. */
export function Inspect({ parts, known, before }: { parts: string[]; known: string[]; before: boolean }) {
  const [bad, setBad] = useState(false)
  return (
    <>
      {parts.length > 0 && (
        <fieldset><legend>Tick what is really there</legend>
          {parts.map((p) => (
            <label key={p} className="tick"><input type="checkbox" name="part" value={p} />
              <span>{p}{known.includes(p) && <em> already reported missing, not on you</em>}</span></label>
          ))}
        </fieldset>
      )}
      <fieldset><legend>Condition</legend>
        <label className="tick"><input type="radio" name="condition" value="good" required onChange={() => setBad(false)} /><span>Looks good</span></label>
        <label className="tick"><input type="radio" name="condition" value="damaged" onChange={() => setBad(true)} /><span>Something is damaged</span></label>
      </fieldset>
      {bad && <label className="field">What is damaged?<textarea name="note" required maxLength={300} rows={2} /></label>}
      <PhotoField label={before ? 'Photo from the same angle (optional)' : 'Photo (optional). The next person compares against it'} />
    </>
  )
}

export function MarkRead() {
  useEffect(() => { void markRead() }, [])
  return null
}

export function PushButton({ publicKey }: { publicKey: string }) {
  const [msg, setMsg] = useState('')
  const [show, setShow] = useState<'' | 'button' | 'blocked' | 'steps'>('')
  useEffect(() => {
    if (!publicKey) return
    if ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window) return setShow(Notification.permission === 'denied' ? 'blocked' : 'button')
    // An iPad says it is a Mac, but no Mac has a touch screen.
    const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
    if (apple && !matchMedia('(display-mode: standalone)').matches) setShow('steps')
  }, [publicKey])
  if (!show) return null
  if (show === 'blocked') return <p className="panel">Alerts are blocked for Baton in your phone or browser settings. Your inbox still has everything.</p>
  if (show === 'steps') return (
    <div className="panel">
      <p>To get alerts on an iPhone or iPad, add Baton to your Home Screen first. This needs iOS 16.4 or later.</p>
      <ol>
        <li>Tap Share. It may be inside the browser&apos;s menu.</li>
        <li>Choose Add to Home Screen.</li>
        <li>Open Baton from the new icon, and sign in if it asks.</li>
        <li>Come back to the inbox there and turn on alerts.</li>
      </ol>
    </div>
  )
  return (
    <div className="panel">
      <p>Get told on this phone when someone needs you, even with Baton closed.</p>
      <button className="btn quiet" onClick={async () => {
        try {
          if ((await Notification.requestPermission()) !== 'granted') return setMsg('Alerts stay off. Your inbox still has everything.')
          await navigator.serviceWorker.register('/sw.js')
          const reg = await navigator.serviceWorker.ready
          const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey })
          const r = await savePush(JSON.parse(JSON.stringify(sub)))
          setMsg(r.error ?? r.ok ?? '')
        } catch { setMsg('This browser would not turn on alerts. Your inbox still has everything.') }
      }}>Turn on alerts</button>
      {msg && <p role="status">{msg}</p>}
    </div>
  )
}

export function Race({ club }: { club: string }) {
  const [out, setOut] = useState<{ results?: RaceResult[]; error?: string; kind?: string }>({})
  const [busy, setBusy] = useState(false)
  const go = async (kind: 'scan' | 'book') => { setBusy(true); try { setOut({ ...(await race(club, kind)), kind }) } catch { setOut({ error: 'That did not run. Try again.' }) } setBusy(false) }
  return (
    <>
      <div className="row">
        <button className="btn" disabled={busy} onClick={() => go('scan')}>Everyone scans the same camera</button>
        <button className="btn" disabled={busy} onClick={() => go('book')}>Everyone books the same slot</button>
      </div>
      <div aria-live="polite">
        {out.error && <p className="error">{out.error}</p>}
        {out.results && <ul className="race">{out.results.map((r) => <li key={r.name} className={r.won ? 'won' : ''}><b>{r.name}</b><span>{r.message}</span></li>)}</ul>}
      </div>
    </>
  )
}

export function Copy({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false)
  return <button className="btn quiet" onClick={() => navigator.clipboard.writeText(value).then(() => setDone(true), () => window.prompt('Copy this link', value))}>{done ? 'Copied' : label}</button>
}
export const Print = () => <button className="btn" onClick={() => window.print()}>Print stickers</button>
