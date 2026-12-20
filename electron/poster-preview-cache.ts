import type { PreparedLayer } from './poster-render'

// Native canvas storage lives outside the JS heap. Bound both raster memory
// and entry count so many tiny layers or long brush histories cannot pile up.
export class PosterPreviewCache {
  private entries = new Map<string, { layer: PreparedLayer; bytes: number }>()
  private pending = new Map<string, Promise<PreparedLayer>>()
  private bytes = 0

  constructor(private budget = 96 * 1024 * 1024) {}

  async get(key: string, prepare: () => Promise<PreparedLayer>) {
    const hit = this.entries.get(key)
    if (hit) {
      this.entries.delete(key)
      this.entries.set(key, hit)
      return hit.layer
    }
    const loading = this.pending.get(key)
    if (loading) return loading
    const request = prepare()
    this.pending.set(key, request)
    try {
      const layer = await request
      const bytes = layer.bytes + key.length * 2
      if (bytes > this.budget) return layer
      for (const [oldest, item] of this.entries) {
        if (this.entries.size < 64 && this.bytes + bytes <= this.budget) break
        this.entries.delete(oldest)
        this.bytes -= item.bytes
      }
      this.entries.set(key, { layer, bytes })
      this.bytes += bytes
      return layer
    } finally { this.pending.delete(key) }
  }
}
