type Receiver = (url: string) => void
type Job = { id: string; revision: number; receivers: Set<Receiver> }

// The same composite can appear in the canvas, sidebar and design library.
// Keep only visible subscriptions in the queue and render at most two at once.
export function createDesignThumbnails(render: (id: string, revision: number) => Promise<string>) {
  const cached = new Map<string, string>()
  const waiting = new Map<string, Job>()
  const running = new Map<string, Job>()

  async function load(key: string, job: Job) {
    let url = ''
    try {
      url = await render(job.id, job.revision)
      if (job.receivers.size) {
        if (cached.size >= 48) cached.delete(cached.keys().next().value!)
        cached.set(key, url)
      }
    } catch { /* Show the unavailable state. Another visit can try again. */ }
    running.delete(key)
    for (const receive of job.receivers) receive(url)
    run()
  }

  function run() {
    for (const [key, job] of waiting) {
      if (running.size >= 2) break
      waiting.delete(key)
      running.set(key, job)
      void load(key, job)
    }
  }

  return (id: string, revision: number, receive: Receiver) => {
    const key = id + '/' + revision
    const url = cached.get(key)
    if (url) {
      cached.delete(key)
      cached.set(key, url)
      receive(url)
      return () => {}
    }
    const job = running.get(key) ?? waiting.get(key) ?? { id, revision, receivers: new Set<Receiver>() }
    job.receivers.add(receive)
    if (!running.has(key)) {
      waiting.set(key, job)
      run()
    }
    return () => {
      job.receivers.delete(receive)
      if (!job.receivers.size && waiting.get(key) === job) waiting.delete(key)
    }
  }
}
