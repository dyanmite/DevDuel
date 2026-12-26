'use client'
export default function Problem({ reset }: { reset: () => void }) {
  return <main><h1>This page did not load</h1><p>Nothing you did was lost, and nothing changed hands. Check your connection and try again.</p><button className="btn" onClick={reset}>Try again</button></main>
}
