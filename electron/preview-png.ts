import type { Canvas } from '@napi-rs/canvas'
import { promisify } from 'node:util'
import * as zlib from 'node:zlib'

const deflate = promisify(zlib.deflate)
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

function chunk(type: string, data: Buffer) {
  const result = Buffer.allocUnsafe(data.length + 12)
  result.writeUInt32BE(data.length)
  result.write(type, 4, 'ascii')
  data.copy(result, 8)
  result.writeUInt32BE(zlib.crc32(result.subarray(4, -4)), result.length - 4)
  return result
}

// The native encoder has no PNG speed setting. For small interactive previews
// only, use a single PNG Sub filter and asynchronous low-compression DEFLATE.
// The file format is still lossless RGBA; final exports use the native encoder.
export async function encodePreviewPng(canvas: Canvas) {
  const { width, height } = canvas
  if (typeof zlib.crc32 !== 'function' || width * height > 1280 * 1280) return canvas.encode('png')
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6 // RGBA
  const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data
  const stride = 4 * width
  const rows = Buffer.allocUnsafe((stride + 1) * height)
  let output = 0
  for (let start = 0; start < pixels.length; start += stride) {
    rows[output++] = 1
    for (let i = start; i < start + 4; i++) rows[output++] = pixels[i]
    for (let i = start + 4; i < start + stride; i++) rows[output++] = pixels[i] - pixels[i - 4]
  }
  const compressed = await deflate(rows, { level: 1 })
  return Buffer.concat([signature, chunk('IHDR', ihdr), chunk('IDAT', compressed), chunk('IEND', Buffer.alloc(0))])
}
