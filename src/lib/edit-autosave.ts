import type { CurrentEditRequest, CurrentEditResult } from './current-edit'

export type SaveStatus = 'idle' | 'dirty' | 'saving' | 'saved' | 'failed'

// One editor owns one queue. All navigation waits for flush(), so an incoming
// draft during a write is still for the same version, on top of that write.
export class EditAutosave {
  private pending?: CurrentEditRequest
  private timer?: ReturnType<typeof setTimeout>
  private running?: Promise<CurrentEditResult | false>

  constructor(
    private save: (request: CurrentEditRequest) => Promise<CurrentEditResult>,
    private accept: (result: CurrentEditResult, type: 'adjust' | 'grade') => void,
    private status: (state: SaveStatus, reason?: string) => void
  ) {}

  get dirty() { return Boolean(this.pending) }

  // Refresh the history guard only on an explicit retry and only if the same
  // immutable destination still exists. SQLite checks both again at commit.
  retry(versionId: string, revision: number) {
    if (this.running || this.pending?.versionId !== versionId) return
    this.pending = { ...this.pending, expectedRevision: revision }
    return this.flush()
  }

  schedule(request: CurrentEditRequest) {
    this.pending = this.pending ? { ...this.pending, edit: request.edit } : request
    if (!this.running) this.status('dirty')
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), 700)
  }

  discard() {
    if (this.running) return
    clearTimeout(this.timer)
    this.pending = undefined
    this.status('idle')
  }

  flush() {
    clearTimeout(this.timer)
    if (this.running) return this.running
    if (!this.pending) return Promise.resolve(undefined)
    this.running = this.drain().finally(() => { this.running = undefined })
    return this.running
  }

  private async drain(): Promise<CurrentEditResult | false> {
    this.status('saving')
    try {
      let result: CurrentEditResult
      do {
        const request = this.pending!
        result = await this.save(request)
        if (request === this.pending) this.pending = undefined
        else this.pending = { ...this.pending!, versionId: result.version.id, expectedRevision: result.history.revision }
        this.accept(result, request.edit.type)
      } while (this.pending)
      this.status('saved')
      return result
    } catch (cause) {
      const message = cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : ''
      this.status('failed', message || '保存失败，请检查磁盘空间后重试')
      return false
    } finally { clearTimeout(this.timer) }
  }
}
