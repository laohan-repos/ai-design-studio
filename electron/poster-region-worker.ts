import { parentPort, workerData } from 'node:worker_threads'
import { renderRegionWork, type RegionWork } from './poster-region-render'

export type RegionReply =
  | { ok: true; result: Awaited<ReturnType<typeof renderRegionWork>> }
  | { ok: false; message: string }

void renderRegionWork(workerData as RegionWork).then(result => {
  parentPort?.postMessage({ ok: true, result } satisfies RegionReply)
}).catch(error => {
  const message = error instanceof Error && /^(选区|图层|模型返回|无法读取这份|局部重绘)/.test(error.message)
    ? error.message : '无法处理局部重绘的图片'
  parentPort?.postMessage({ ok: false, message } satisfies RegionReply)
})
