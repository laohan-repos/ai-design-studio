import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { StudioDatabase } from '../electron/database'

// Close every handle (including those from restart checks) before removing the
// fixture, since Windows cannot remove database files that are still open.
export async function testDatabase(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'chutu-db-'))
  const handles: StudioDatabase[] = []
  const open = async () => {
    const db = await StudioDatabase.open(join(root, 'studio.db'))
    handles.push(db)
    return db
  }
  t.after(async () => {
    for (const db of handles) db.close()
    await rm(root, { recursive: true, force: true })
  })
  return { root, open }
}
