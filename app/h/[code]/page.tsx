import { requireUser } from '@/lib/auth.ts'
import { scan } from '../../actions'
import { ActionForm } from '../../ui/client'
import { Shell } from '../../ui/parts'

// Opening the link does not claim anything by itself; the form below does. So link previews cannot use up a code.
export default async function Scan({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  await requireUser(`/h/${code}`)
  return <Shell><h1>Checking the code</h1><ActionForm action={scan} submit="Check the item" hidden={{ code }} auto /></Shell>
}
