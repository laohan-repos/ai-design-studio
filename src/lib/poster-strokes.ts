// Keep one history entry per stroke, even if the next stroke starts before
// the preceding save returns. Only chain onto a revision we actually saved.
export class PosterStrokeQueue {
  private tail?: Promise<number | undefined>

  constructor(private saving: (saving: boolean) => void, private failed: (error: unknown) => void) {}

  get pending() { return !!this.tail }

  enqueue(revision: number, save: (revision: number) => Promise<number>) {
    if (!this.tail) this.saving(true)
    const current = (this.tail ?? Promise.resolve(revision)).then(async base => {
      // Later strokes may sample failed pixels with the clone tool.
      if (base === undefined) return
      try { return await save(base) }
      catch (error) { this.failed(error) }
    })
    this.tail = current
    void current.then(() => {
      if (this.tail !== current) return
      this.tail = undefined
      this.saving(false)
    })
    return current
  }
}

export type BrushState = { saving: boolean; saved?: { revision: number; layerKey: string }; failures: number }

type LoadedRaster = { view: { revision: number }; failures: number; layerKey: string }

// Local strokes mutate the working bitmap before the next authoritative image
// arrives. A sibling commit can advance the document revision in that gap.
export function brushRasterState(loaded: LoadedRaster | undefined, brush: BrushState, layerKey: string) {
  if (!loaded || loaded.failures !== brush.failures) return 'stale'
  if (brush.saving) return 'working'
  if (brush.saved && loaded.view.revision < brush.saved.revision) {
    // Undo may return to the cached layer key, but its bitmap was painted on.
    return brush.saved.layerKey === layerKey ? 'working' : 'stale'
  }
  return loaded.layerKey === layerKey ? 'ready' : 'stale'
}
