import type { Worker } from 'node:worker_threads'
import worker from './thumbnail-worker?nodeWorker'
import type { StudioDatabase } from './database'
import { parseArtworkUrl } from '../src/lib/artwork-url'

type ImageBytes = { bytes: Uint8Array; mime: string }
type Job = { run(): Promise<ImageBytes | undefined>; resolve(value?: ImageBytes): void }
const cacheSize = 32 * 1024 * 1024

// Source reads happen only when a decoder is available. A rapid pan shouldn't
// queue hundreds of full-resolution buffers in the Electron process.
export class ArtworkImages {
  private cache = new Map<string, ImageBytes>()
  private size = 0
  private inflight = new Map<string, { signals: AbortSignal[]; promise: Promise<ImageBytes | undefined> }>()
  private queue: Job[] = []
  private workers: Worker[] = []
  private busy = 0
  private closed = false

  constructor(private db: StudioDatabase) {}

  original(url: string) {
    const ref = parseArtworkUrl(url)
    if (!ref) return
    const source = this.db.getArtworkSource(ref.artworkId, ref.versionId)
    if (!source) throw new Error('图片版本已不存在')
    return source
  }

  private async thumbnail(source: ImageBytes, edge: number): Promise<ImageBytes> {
    const task = this.workers.pop() ?? worker({})
    try {
      const bytes = await new Promise<Uint8Array | null>((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timer)
          task.off('message', done)
          task.off('error', fail)
          task.off('exit', fail)
        }
        const done = (value: Uint8Array | null) => { cleanup(); resolve(value) }
        const fail = () => { cleanup(); reject(new Error('缩略图处理失败')) }
        const timer = setTimeout(fail, 15000)
        task.once('message', done)
        task.once('error', fail)
        task.once('exit', fail)
        task.postMessage({ bytes: source.bytes, edge })
      })
      if (this.closed) void task.terminate()
      else this.workers.push(task)
      return bytes ? { bytes, mime: 'image/webp' } : source
    } catch {
      void task.terminate()
      return source
    }
  }

  private pump() {
    while (this.busy < 2 && this.queue.length) {
      const job = this.queue.shift()!
      this.busy++
      void job.run().then(job.resolve, () => job.resolve()).finally(() => {
        this.busy--
        setImmediate(() => this.pump())
      })
    }
  }

  private load(url: string, edge: number, signal: AbortSignal) {
    const hit = this.cache.get(url)
    if (hit) {
      this.cache.delete(url)
      this.cache.set(url, hit)
      return hit
    }
    const pending = this.inflight.get(url)
    if (pending) {
      pending.signals.push(signal)
      return pending.promise
    }
    const signals = [signal]
    const promise = new Promise<ImageBytes | undefined>(resolve => {
      const job: Job = { resolve, run: async () => {
        if (this.closed || signals.every(item => item.aborted)) return
        const source = this.original(url)
        if (!source) return
        const result = await this.thumbnail(source, edge)
        if (result.bytes.byteLength <= cacheSize && !this.closed && this.inflight.get(url)?.signals === signals) {
          this.cache.set(url, result)
          this.size += result.bytes.byteLength
          while (this.size > cacheSize || this.cache.size > 1024) {
            const [key, old] = this.cache.entries().next().value!
            this.cache.delete(key)
            this.size -= old.bytes.byteLength
          }
        }
        return result
      } }
      // Zooming back to a handful of cards should not wait for every small
      // thumbnail requested by a previous fit-to-screen gesture.
      if (edge === 96) this.queue.push(job)
      else this.queue.unshift(job)
      this.pump()
    }).finally(() => {
      if (this.inflight.get(url)?.signals === signals) this.inflight.delete(url)
    })
    this.inflight.set(url, { signals, promise })
    return promise
  }

  async serve(request: Request) {
    const ref = parseArtworkUrl(request.url)
    const origin = process.env.ELECTRON_RENDERER_URL ? new URL(process.env.ELECTRON_RENDERER_URL).origin : 'file://'
    const from = request.headers.get('origin')
    if (!ref || request.method !== 'GET' || (from && from !== origin)) return new Response(null, { status: 403 })
    const source = ref.edge ? await this.load(request.url, ref.edge, request.signal)
      : this.db.getArtworkSource(ref.artworkId, ref.versionId)
    if (!source || !/^image\/[a-z0-9.+-]+$/i.test(source.mime)) return new Response(null, { status: 404 })
    return new Response(source.bytes as BodyInit, { headers: {
      'Content-Type': source.mime, 'Access-Control-Allow-Origin': origin, 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; sandbox", 'X-Content-Type-Options': 'nosniff'
    } })
  }

  clear() {
    this.cache.clear()
    this.inflight.clear()
    this.size = 0
  }

  close() {
    this.closed = true
    this.clear()
    for (const job of this.queue.splice(0)) job.resolve()
    for (const task of this.workers.splice(0)) void task.terminate()
  }
}
