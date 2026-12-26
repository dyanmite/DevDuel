import type { MetadataRoute } from 'next'
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Baton', short_name: 'Baton', description: 'Know who is responsible for club gear right now.',
    start_url: '/', display: 'standalone', background_color: '#e6ebf1', theme_color: '#14243f',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }],
  }
}
