import QRCode from 'qrcode'
import { origin, requireUser } from '@/lib/auth.ts'
import { clubFor, gear } from '@/lib/queries.ts'
import { Print } from '../../../ui/client'
import { Lost, Shell } from '../../../ui/parts'

export default async function Stickers({ params }: { params: Promise<{ club: string }> }) {
  const { club: id } = await params
  const me = await requireUser(`/c/${id}/stickers`)
  const club = await clubFor(me.id, id)
  if (club?.role !== 'manager') return <Lost what="Only managers can open this page" />
  const base = await origin()
  const items = await Promise.all((await gear(id)).map(async (i) => ({ ...i, svg: await QRCode.toString(`${base}/i/${i.sticker}?scan=1`, { type: 'svg', margin: 0 }) })))
  return (
    <Shell club={club}>
      <div className="noprint"><h1>Stickers</h1><p>Stick one on each item. Scanning it shows who has it. A sticker can never move an item by itself, so a photo of one is harmless.</p><Print /></div>
      <ul className="stickers">{items.map((i) => <li key={i.id}><div dangerouslySetInnerHTML={{ __html: i.svg }} /><p><b>{i.name}</b><br />{club.name}<br />{i.sticker}</p></li>)}</ul>
    </Shell>
  )
}
