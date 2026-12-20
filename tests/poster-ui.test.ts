import test from 'node:test'
import assert from 'node:assert/strict'
import { layerPlacement, layerSourcePlacement } from '../src/lib/poster-preview'
import { PosterStrokeQueue, brushRasterState } from '../src/lib/poster-strokes'
import { layerKey } from '../src/lib/design-changes'
import { initialContent, type PosterContent } from '../src/lib/poster'

test('layer transforms use the document center of the selection and rotate after stretching', () => {
  const placement = layerPlacement({ width: 800, height: 400 }, { x: -100, y: 100, width: 400, height: 100 }, -30)
  assert.equal(placement, 'translate3d(12.5%, 37.5%, 0) rotate(-30deg) scale(0.5, 0.25) translate(-50%, -50%)')
})

test('a restored mask can extend beyond the anchor without shifting the selection', () => {
  assert.deepEqual(layerSourcePlacement({ x: 0, y: 0, width: 1, height: 1 }),
    { left: '0%', top: '0%', width: '100%', height: '100%' })
  assert.deepEqual(layerSourcePlacement({ x: 0.25, y: 0.125, width: 0.5, height: 0.25 }),
    { left: '-50%', top: '-50%', width: '200%', height: '400%' })
})

test('rapid brush strokes each commit in order against the revision returned by the previous save', async () => {
  const busy: boolean[] = []
  const errors: unknown[] = []
  const queue = new PosterStrokeQueue(value => busy.push(value), cause => errors.push(cause))
  let resolveFirst!: (value: number) => void
  const first = new Promise<number>(resolve => { resolveFirst = resolve })
  const commits: number[] = []
  const a = queue.enqueue(6, async revision => { commits.push(revision); return first })
  const b = queue.enqueue(6, async revision => { commits.push(revision); return revision + 1 })
  const c = queue.enqueue(6, async revision => { commits.push(revision); return revision + 1 })
  await Promise.resolve()
  assert.equal(queue.pending, true)
  assert.deepEqual(busy, [true])
  assert.deepEqual(commits, [6])
  resolveFirst(9)
  assert.deepEqual(await Promise.all([a, b, c]), [9, 10, 11])
  assert.deepEqual(commits, [6, 9, 10])
  assert.deepEqual(busy, [true, false])
  assert.deepEqual(errors, [])
  assert.equal(queue.pending, false)
})

test('a failed stroke stops dependent strokes and the next sequence can use a new revision', async () => {
  const failed = new Error('revision conflict')
  const errors: unknown[] = []
  const busy: boolean[] = []
  const queue = new PosterStrokeQueue(value => busy.push(value), cause => errors.push(cause))
  const results = await Promise.all([
    queue.enqueue(3, async revision => revision + 1),
    queue.enqueue(3, async () => { throw failed }),
    queue.enqueue(3, async () => 123)
  ])
  assert.deepEqual(results, [4, undefined, undefined])
  assert.deepEqual(errors, [failed])
  assert.equal(queue.pending, false)
  assert.equal(await queue.enqueue(8, async revision => revision + 1), 9)
  assert.deepEqual(busy, [true, false, true, false])
})

test('editing a sibling layer preserves the working raster, including the gap between local strokes', () => {
  const loaded = { view: { revision: 1 }, failures: 0, layerKey: layerKey(initialContent, 'subject') }
  const sibling = { ...initialContent, shadow: { ...initialContent.shadow, visible: true } }
  const brush = { saving: false, failures: 0 }
  assert.equal(brushRasterState(loaded, brush, layerKey(sibling, 'subject')), 'ready')
  const painted: PosterContent = { ...initialContent, layerMasks: { subject: {
    base: { type: 'reveal' }, strokes: [{ mode: 'hide', radius: 0.02, points: [{ x: 0.4, y: 0.5 }] }]
  } } }
  const saved = { revision: 2, layerKey: layerKey(painted, 'subject') }
  const working = { ...brush, saved }
  const afterSibling = layerKey({ ...painted, shadow: sibling.shadow }, 'subject')
  assert.equal(brushRasterState(loaded, working, afterSibling), 'working')
  assert.equal(brushRasterState({ ...loaded, view: { revision: 3 }, layerKey: afterSibling }, working, afterSibling), 'ready')
  // Undo can restore the same key as the original raster, but its working copy now includes strokes.
  assert.equal(brushRasterState(loaded, working, loaded.layerKey), 'stale')
  assert.equal(brushRasterState(loaded, { ...working, failures: 1 }, afterSibling), 'stale')
})
