import { AsyncLocalStorage } from 'node:async_hooks'
import type { ImageJob, ImageJobPreview, ImageJobSpec } from '../src/lib/image-jobs'
import type { ProviderCheckpoint } from './image-provider'
import type { Database } from './sqlite'

// Only info is public. Provider URLs can contain signed tickets. Neither the
// model configuration nor a copy of its API key belongs in a job.
export type JobRecord = {
  info: Omit<ImageJob, 'canRetry' | 'canCancel' | 'requiresConfirmation'>
  input: ImageJobSpec
  modelId: string
  modelHash: string
  checkpoint?: ProviderCheckpoint
  received?: boolean
  rejected?: boolean
}
type Actor = ImageJob['actor']

export function describeJob({ info, checkpoint, received, rejected }: JobRecord): ImageJob {
  const canRetry = ['failed', 'cancelled', 'uncertain'].includes(info.status)
  return { ...info, canRetry, canCancel: info.status === 'queued' || info.status === 'running',
    requiresConfirmation: canRetry && info.submitted && !checkpoint && !received && !rejected }
}

export function initializeImageJobs(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS image_jobs (
      id TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL,
      status TEXT NOT NULL, state_json TEXT NOT NULL,
      basis BLOB, output TEXT, preview TEXT, patch BLOB
    );
    CREATE INDEX IF NOT EXISTS idx_image_jobs_status ON image_jobs(status);
    CREATE INDEX IF NOT EXISTS idx_image_jobs_pending ON image_jobs(id) WHERE patch IS NOT NULL;
    CREATE TABLE IF NOT EXISTS image_queue_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1), paused INTEGER NOT NULL DEFAULT 0
    );
    INSERT OR IGNORE INTO image_queue_settings (id) VALUES (1);
  `)
}

type Application = { jobId: string; actor: Actor; check: () => void }

export class ImageJobStore {
  private application = new AsyncLocalStorage<Application>()

  constructor(private db: Database, private write: <T>(action: () => T) => Promise<T>) {}

  get(id: string): JobRecord {
    const row = this.db.get('SELECT state_json FROM image_jobs WHERE id = ?', [id])
    if (!row) throw new Error('找不到该后台任务')
    return JSON.parse(String(row.state_json))
  }

  list() {
    return this.db.rows('SELECT state_json FROM image_jobs ORDER BY rowid DESC')
      .map(([json]) => describeJob(JSON.parse(String(json))))
  }

  get paused() { return Boolean(this.db.get('SELECT paused FROM image_queue_settings WHERE id = 1')?.paused) }

  setPaused(paused: boolean) {
    return this.write(() => {
      this.db.run('UPDATE image_queue_settings SET paused = ? WHERE id = 1', [Number(paused)])
    })
  }

  queued(limit: number) {
    // Even when paused, recover the results of requests already sent. In
    // particular a signed download link may expire during the pause.
    return this.db.rows(`SELECT id FROM image_jobs WHERE status = 'queued'
      AND (? = 0 OR json_extract(state_json, '$.info.submitted') = 1) ORDER BY rowid LIMIT ?`, [Number(this.paused), limit])
      .map(([id]) => String(id))
  }

  submit(key: string, fingerprint: string, create: () => JobRecord) {
    return this.write(() => {
      const existing = this.db.get('SELECT fingerprint, state_json FROM image_jobs WHERE request_key = ?', [key])
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new Error('该 requestId 已用于其他参数，未重复提交')
        return describeJob(JSON.parse(String(existing.state_json)))
      }
      const record = create()
      this.db.run('INSERT INTO image_jobs (id, request_key, fingerprint, status, state_json) VALUES (?, ?, ?, ?, ?)',
        [record.info.jobId, key, fingerprint, record.info.status, JSON.stringify(record)])
      return describeJob(record)
    })
  }

  private persist(record: JobRecord) {
    record.info.updatedAt = Date.now()
    this.db.run('UPDATE image_jobs SET state_json = ?, status = ? WHERE id = ?',
      [JSON.stringify(record), record.info.status, record.info.jobId])
  }

  recover() {
    return this.write(() => {
      for (const [json] of this.db.rows("SELECT state_json FROM image_jobs WHERE status = 'running'")) {
        const record: JobRecord = JSON.parse(String(json))
        const info = record.info
        if (info.submitted && !record.checkpoint && !record.received) {
          info.status = info.phase = 'uncertain'
          info.error = '退出前已开始提交，无法确认服务商是否收到。请先核对结果或账单。'
        } else info.status = info.phase = 'queued'
        this.persist(record)
      }
    })
  }

  update(id: string, change: (record: JobRecord) => void) {
    return this.write(() => {
      const record = this.get(id)
      change(record)
      this.persist(record)
      return record
    })
  }

  // These small helpers run inside the same transaction as the state change.
  setBasis(id: string, basis?: Buffer) {
    this.db.run('UPDATE image_jobs SET basis = ? WHERE id = ?', [basis ?? null, id])
  }

  setOutput(id: string, output: string) {
    this.db.run('UPDATE image_jobs SET output = ? WHERE id = ?', [output, id])
  }

  output(id: string) {
    const row = this.db.get('SELECT output, basis FROM image_jobs WHERE id = ?', [id])
    if (!row?.output) throw new Error('找不到已接收的图片')
    return { src: String(row.output), basis: row.basis ? Buffer.from(row.basis as Uint8Array) : undefined }
  }

  preview(id: string): ImageJobPreview | undefined {
    const json = this.db.get('SELECT preview FROM image_jobs WHERE id = ?', [id])?.preview
    if (json) return JSON.parse(String(json))
  }

  // Called by the artwork/version insertion transaction, or update() for a
  // region. Cancellation and writing a result have one serialization point.
  complete(id: string, attempt: number, result: { artworkId?: string; versionId?: string; detached?: boolean }, preview?: ImageJobPreview, patch?: Buffer) {
    const record = this.get(id)
    if (record.info.attempt !== attempt || record.info.status !== 'running' || !record.received) throw new Error('此任务已停止')
    Object.assign(record.info, result)
    record.info.status = record.info.phase = 'completed'
    record.info.progress = 100
    record.received = false
    delete record.checkpoint
    this.db.run('UPDATE image_jobs SET output = NULL, basis = NULL, preview = ?, patch = ? WHERE id = ?',
      [preview ? JSON.stringify(preview) : null, patch ?? null, id])
    this.persist(record)
    if (patch) this.detachMissingPreviews()
  }

  // A deletion can happen either before or after a delayed redraw arrives.
  // Retain its preview, but never attach the patch to a recreated destination.
  detachMissingPreviews() {
    this.db.run(`UPDATE image_jobs SET patch = NULL, state_json = json_set(state_json, '$.info.detached', json('true'))
      WHERE patch IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM designs WHERE id = json_extract(image_jobs.state_json, '$.info.designId')
      ) AND NOT EXISTS (
        SELECT 1 FROM artworks WHERE id = json_extract(image_jobs.state_json, '$.info.artworkId')
      )`)
  }

  finishPreview(id: string, attempt: number, preview: ImageJobPreview, patch?: Buffer) {
    return this.write(() => this.complete(id, attempt, patch ? {} : { detached: true }, preview, patch))
  }

  async apply(id: string, actor: Actor, check: () => void, save: (patch: Buffer) => Promise<unknown>) {
    const job = this.get(id)
    if (job.info.kind !== 'redraw' || job.info.status !== 'completed') throw new Error('任务没有可应用的局部重绘结果')
    if (job.info.applied) return describeJob(job)
    if (job.info.detached) throw new Error('重绘目标已删除，仅保留预览')
    check()
    const patch = this.db.get('SELECT patch FROM image_jobs WHERE id = ?', [id])?.patch
    if (!patch) throw new Error('找不到局部重绘结果')
    await this.application.run({ jobId: id, actor, check }, () => save(Buffer.from(patch as Uint8Array)))
    return describeJob(this.get(id))
  }

  // The receipt and the poster edit must survive a crash together. Scope it
  // to this one save, including retries due to intervening sibling edits.
  commitApplication(documentId: string, design: boolean) {
    const pending = this.application.getStore()
    if (!pending) return
    pending.check()
    const job = this.get(pending.jobId)
    if (job.input.kind !== 'redraw' || job.input.artworkId !== documentId || job.input.design !== design ||
        job.info.status !== 'completed' || job.info.applied) throw new Error('此重绘结果已应用或目标不匹配')
    job.info.applied = true
    this.db.run('UPDATE image_jobs SET patch = NULL WHERE id = ?', [pending.jobId])
    this.persist(job)
    return pending.actor
  }
}
