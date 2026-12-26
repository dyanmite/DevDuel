import type { Metadata, Viewport } from 'next'
import { Permanent_Marker, Schibsted_Grotesk } from 'next/font/google'
import './globals.css'

const body = Schibsted_Grotesk({ subsets: ['latin'], variable: '--body' })
const marker = Permanent_Marker({ subsets: ['latin'], weight: '400', variable: '--marker' })

export const metadata: Metadata = {
  title: 'Baton', description: 'Know who is responsible for club gear right now.',
  appleWebApp: { capable: true, title: 'Baton' }, robots: { index: false },
}
export const viewport: Viewport = { themeColor: '#14243f', width: 'device-width', initialScale: 1 }

export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="en" className={`${body.variable} ${marker.variable}`}><body>{children}</body></html>
}
