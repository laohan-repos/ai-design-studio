import { parentPort } from 'node:worker_threads'
import { createCanvas, loadImage } from '@napi-rs/canvas'

parentPort!.on('message', async ({ bytes, edge }: { bytes: Uint8Array; edge: number }) => {
  try {
    const image = await loadImage(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
    const ratio = edge / Math.max(image.width, image.height)
    if (ratio >= 1) return parentPort!.postMessage(null)
    const width = Math.max(1, Math.round(image.width * ratio))
    const height = Math.max(1, Math.round(image.height * ratio))
    const canvas = createCanvas(width, height)
    const ctx = canvas.getContext('2d')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, 0, 0, width, height)
    // Use a compact transparent preview. Originals never go through this path.
    const thumbnail = await canvas.encode('webp', 84)
    parentPort!.postMessage(thumbnail)
  } catch { parentPort!.postMessage(null) }
})
