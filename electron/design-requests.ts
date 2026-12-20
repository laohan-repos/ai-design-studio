import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import type { DesignSummary } from '../src/lib/design'
import type { DesignCandidate } from '../src/lib/design-candidates'
import type { Database } from './sqlite'

export function initializeDesignRequests(db: Database) {
  // Keep a tombstone for a deleted design so a late create retry cannot
  // resurrect it. The receipt may contain a user-supplied name or export path.
  db.exec(`
    CREATE TABLE IF NOT EXISTS design_requests (
      id TEXT PRIMARY KEY,
      fingerprint TEXT NOT NULL,
      design_id TEXT NOT NULL,
      result_json TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_design_requests_design ON design_requests(design_id);
    CREATE TRIGGER IF NOT EXISTS clear_design_receipts AFTER DELETE ON designs
      BEGIN UPDATE design_requests SET result_json = NULL WHERE design_id = OLD.id; END;
  `)
}

type Key = { id: string; fingerprint: string }
type Receipt = Record<string, unknown>
type Mutation = Key & { beforeCommit?: () => void; receipt?: Receipt }
type Input = { requestId: string }
const digest = (text: string) => createHash('sha256').update(text).digest('hex')

export class DesignRequestConflict extends Error {}

export class DesignRequests {
  private readonly active = new Map<string, { fingerprint: string; promise: Promise<Receipt> }>()
  private readonly mutation = new AsyncLocalStorage<Mutation>()

  constructor(private db: Database, private summary: (id: string) => DesignSummary) {}

  get actor(): 'ai' | 'user' { return this.mutation.getStore() ? 'ai' : 'user' }

  // Every MCP connection has its own server, but all share the store. Zod
  // normalizes property order and applies defaults before fingerprinting.
  private async once(tool: string, input: Input, execute: (key: Key) => Promise<Receipt>): Promise<Receipt> {
    const id = digest(input.requestId)
    const fingerprint = digest(JSON.stringify([tool, input]))
    const pending = this.active.get(id)
    const saved = pending ?? this.db.get('SELECT fingerprint, result_json FROM design_requests WHERE id = ?', [id])
    if (saved && saved.fingerprint !== fingerprint) throw new DesignRequestConflict('该 requestId 已用于其他操作或参数，请为新操作使用新 ID')
    if (pending) return pending.promise
    if (saved && 'result_json' in saved) {
      if (!saved.result_json) throw new DesignRequestConflict('这次请求的设计稿已删除，不会重新创建')
      const receipt = JSON.parse(String(saved.result_json))
      if (receipt.pendingExport) throw new DesignRequestConflict('上次导出结果未确认，请先检查下载目录，确需重新导出时使用新 requestId')
      return receipt
    }
    const promise = execute({ id, fingerprint })
    this.active.set(id, { fingerprint, promise })
    try { return await promise }
    finally { this.active.delete(id) }
  }

  private record(key: Key, designId: string, result: Receipt) {
    this.db.run('INSERT INTO design_requests (id, fingerprint, design_id, result_json) VALUES (?, ?, ?, ?)',
      [key.id, key.fingerprint, designId, JSON.stringify(result)])
  }

  write(tool: string, input: Input, action: () => Promise<unknown>, beforeCommit?: () => void) {
    return this.once(tool, input, async key => {
      const request: Mutation = { ...key, beforeCommit }
      await this.mutation.run(request, action)
      if (!request.receipt) throw new Error('设计稿写入未完成')
      return request.receipt
    })
  }

  // Called inside DesignStore's own SQLite transaction, including when an
  // operation reached it via PosterService after asynchronous rendering.
  commit(designId: string, candidate?: DesignCandidate) {
    const request = this.mutation.getStore()
    if (!request) return
    // A candidate only records an alternative. It must be savable while the
    // user holds the active layer, with the same idempotency as a direct edit.
    if (!candidate) request.beforeCommit?.()
    const design = { ...this.summary(designId) }
    request.receipt = candidate ? { design, candidate } : { design }
    this.record(request, designId, request.receipt)
  }

  export(input: Input & { designId: string }, action: (reserve: () => void) => Promise<Receipt>) {
    return this.once('export_design', input, async key => {
      // A filesystem write cannot join the SQLite transaction. Reserve the
      // request just before writing so an interrupted export won't run twice.
      let reserved = false
      const result = await action(() => {
        this.record(key, input.designId, { pendingExport: true })
        reserved = true
      }).catch(error => {
        if (reserved) this.db.run('DELETE FROM design_requests WHERE id = ?', [key.id])
        throw error
      })
      try {
        this.db.run('UPDATE design_requests SET result_json = ? WHERE id = ? AND result_json IS NOT NULL',
          [JSON.stringify(result), key.id])
      } catch {
        return { ...result, warning: '文件已导出，保存请求记录失败，请保留返回的文件路径' }
      }
      return result
    })
  }
}
