import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, Check, ChevronRight, CircleAlert, Clock3, Download, ImagePlus, Images, ListChecks, LoaderCircle, LocateFixed, Paintbrush, Pause, Play, RotateCw, X } from 'lucide-react'
import type { InfiniteCanvasRecord } from '@/types'
import type { ImageJob, ImageJobPreview, ImageJobSpec } from '@/lib/image-jobs'
import { Button } from './ui/button'
import { SettingsSheet } from './SettingsSheet'
import './ImageJobs.css'

const names = { generate: '文生图', version: '图生图', redraw: '局部重绘' }
const icons = { generate: ImagePlus, version: Images, redraw: Paintbrush }
const phases = {
  queued: '排队中', preparing: '准备图片', submitting: '等待模型返回', polling: '生成中',
  downloading: '下载结果', saving: '保存结果', completed: '已完成', failed: '失败', cancelled: '已取消', uncertain: '结果待确认'
}
const date = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const active = (job: ImageJob) => job.status === 'queued' || job.status === 'running'
const needsReview = (job: ImageJob) => job.status === 'uncertain' || job.status === 'failed'
const readyToApply = (job: ImageJob) => job.kind === 'redraw' && job.status === 'completed' && !job.applied && !job.detached
const message = (error: unknown) => error instanceof Error
  ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '任务操作失败，请重试。'

function phase(job: ImageJob) {
  if (job.detached) return '仅保留结果'
  if (readyToApply(job)) return '待应用'
  if (job.applied && job.kind === 'redraw') return '已应用'
  if (job.status === 'running' && job.progress !== undefined) return phases[job.phase] + ' ' + Math.round(job.progress) + '%'
  return phases[job.phase]
}

// A lost IPC reply can follow a successful enqueue. Reuse the key until a
// receipt arrives, and share a single promise for simultaneous form events.
export function useImageJobSubmission() {
  const [submitting, setSubmitting] = useState(false)
  const last = useRef<{ input: string; requestId: string }>()
  const pending = useRef<Promise<ImageJob>>()
  const submit = useCallback((spec: ImageJobSpec) => {
    if (pending.current) return pending.current
    const input = JSON.stringify(spec)
    if (last.current?.input !== input) last.current = { input, requestId: crypto.randomUUID() }
    setSubmitting(true)
    pending.current = window.studio.submitImageJob({ ...spec, requestId: last.current.requestId }).then(job => {
      last.current = undefined
      return job
    }).catch(error => { throw new Error(message(error)) }).finally(() => {
      pending.current = undefined
      setSubmitting(false)
    })
    return pending.current
  }, [])
  return { submit, submitting }
}

type Jobs = { jobs: ImageJob[]; paused: boolean; show(jobId?: string): void }
const JobsContext = createContext<Jobs>({ jobs: [], paused: false, show: () => {} })
type Location = {
  canvases: InfiniteCanvasRecord[]
  onLocate?(canvasId: string, id: string): void
}

export function ImageJobsProvider({ children, canvases, onLocate, onNotify }: Location & {
  children: ReactNode
  onNotify(text: string): void
}) {
  const [jobs, setJobs] = useState<ImageJob[]>()
  const [paused, setPaused] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<{ jobId?: string }>()
  const current = useRef<ImageJob[]>()
  const request = useRef(0)
  const load = useCallback(async () => {
    const serial = ++request.current
    try {
      const { jobs: next, paused } = await window.studio.listImageJobs()
      if (request.current !== serial) return
      const before = current.current
      if (before) {
        const running = new Set(before.filter(active).map(job => job.jobId))
        const finished = next.find(job => running.has(job.jobId) && !active(job) && job.status !== 'cancelled')
        if (finished) onNotify(names[finished.kind] + phase(finished) + '，可在「后台任务」中查看')
      }
      current.current = next
      setPaused(paused)
      setJobs(next)
      setError('')
    } catch (cause) {
      if (request.current === serial) setError(message(cause))
    }
  }, [onNotify])
  useEffect(() => {
    // Combine adjacent local transitions so a large task history is not
    // transferred repeatedly in the same turn of the renderer.
    let timer: ReturnType<typeof setTimeout> | undefined
    const unsubscribe = window.studio.onImageJobsChanged(() => {
      timer ??= setTimeout(() => { timer = undefined; void load() }, 50)
    })
    void load()
    return () => { request.current++; clearTimeout(timer); unsubscribe() }
  }, [load])
  const value = useMemo<Jobs>(() => ({
    jobs: jobs ?? [], paused, show: jobId => { setOpen({ jobId }); void load() }
  }), [jobs, paused, load])

  return <JobsContext.Provider value={value}>
    {children}
    {open && <JobCenter jobs={jobs} paused={paused} initial={open.jobId} canvases={canvases} onLocate={onLocate}
      loadError={error} reload={load} onClose={() => setOpen(undefined)} />}
  </JobsContext.Provider>
}

export function ImageJobButton({ label }: { label?: boolean }) {
  const { jobs, show, paused } = useContext(JobsContext)
  const running = jobs.filter(active).length
  const review = jobs.filter(job => needsReview(job) || readyToApply(job)).length
  const count = running || review
  const status = paused ? ' · 队列已暂停' : count ? ' · ' + count + (running ? ' 项进行中' : ' 项待处理') : ''
  return <button type="button" className="chrome-icon image-jobs-button no-drag" aria-label="后台任务" title={'后台任务' + status}
    aria-haspopup="dialog" data-state={running ? 'active' : review ? 'review' : 'idle'} onClick={() => show()}>
    {paused ? <Pause /> : running ? <LoaderCircle className="animate-spin" /> : <ListChecks />}
    {label && <span>任务</span>}
    {!!count && <b>{count > 99 ? '99+' : count}</b>}
  </button>
}

export function JobLink({ jobId }: { jobId: string }) {
  const { jobs, show } = useContext(JobsContext)
  const job = jobs.find(item => item.jobId === jobId)
  return <button type="button" className="image-job-link" onClick={() => show(jobId)}>
    <ListChecks className="size-4" />后台任务{job && ' · ' + phase(job)}<ChevronRight className="ml-auto size-4" />
  </button>
}

type Filter = 'all' | 'active' | 'review' | 'done'
const filters = [
  ['all', '全部'], ['active', '进行中'], ['review', '待处理'], ['done', '已完成']
] as const

type Action = 'retry' | 'cancel' | 'apply'
type Pending = { job: ImageJob; action: Action }
function JobCenter({ initial, jobs, paused, loadError, reload, canvases, onClose, onLocate }: Location & {
  initial?: string
  paused: boolean
  jobs?: ImageJob[]
  loadError: string
  reload(): Promise<void>
  onClose(): void
}) {
  const [selected, setSelected] = useState(initial)
  const [filter, setFilter] = useState<Filter>('all')
  const [limit, setLimit] = useState(50)
  const [pending, setPending] = useState<Pending>()
  const [confirm, setConfirm] = useState<Pending>()
  const [error, setError] = useState('')
  const job = jobs?.find(item => item.jobId === selected)
  const [switching, setSwitching] = useState(false)
  const busy = !!pending || switching
  const changes = useRef(false)
  const groups = useMemo(() => ({
    all: jobs ?? [],
    active: jobs?.filter(active) ?? [],
    review: jobs?.filter(job => needsReview(job) || readyToApply(job)) ?? [],
    done: jobs?.filter(job => job.status === 'completed' && !readyToApply(job)) ?? []
  }), [jobs])
  const canvasNames = useMemo(() => new Map(canvases.map(canvas => [canvas.id, canvas.name])), [canvases])
  const target = (item: ImageJob) => {
    const canvas = canvasNames.get(item.canvasId)
    const name = item.kind !== 'generate' && item.targetName
    const layer = item.layerId === 'subject' ? '主体' : item.layerId === 'background' ? '背景' : item.layerId?.replace(/^image:/, '')
    return [canvas || item.targetName || '原画布', name && name !== canvas && name, layer].filter(Boolean).join(' / ')
  }
  const navigate = (jobId?: string) => {
    setError('')
    setSelected(jobId)
  }
  async function togglePause() {
    if (busy) return
    setSwitching(true)
    setError('')
    try {
      await window.studio.setImageQueuePaused(!paused)
      await reload()
    } catch (cause) { setError(message(cause)) }
    finally { setSwitching(false) }
  }
  async function run(item: ImageJob, action: Action, confirmed = false) {
    if (changes.current) return
    setError('')
    if (!confirmed && ((action === 'retry' && item.requiresConfirmation) || (action === 'cancel' && item.submitted))) {
      setConfirm({ job: item, action })
      return
    }
    changes.current = true
    setConfirm(undefined)
    setPending({ job: item, action })
    try {
      if (action === 'retry') {
        await window.studio.retryImageJob(item.jobId, item.attempt, confirmed)
        setSelected(item.jobId)
      } else if (action === 'cancel') await window.studio.cancelImageJob(item.jobId, item.attempt)
      else await window.studio.applyImageJob(item.jobId)
    } catch (cause) { setError(message(cause)) }
    finally { changes.current = false; setPending(undefined); reload() }
  }

  function actions(item: ImageJob, detail = false) {
    if (pending?.job.jobId === item.jobId) return <LoaderCircle className="size-4 animate-spin" aria-label="正在处理" />
    if (item.canCancel) return <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(item, 'cancel')}>取消任务</Button>
    if (item.canRetry) return <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(item, 'retry')}
      title={item.requiresConfirmation ? '需确认后重新提交，可能再次扣费' : '继续任务'}>
      <RotateCw className="size-3.5" />重试
    </Button>
    if (!detail && item.status === 'completed') return <Button size="sm" variant={readyToApply(item) ? 'default' : 'outline'}
      disabled={busy} onClick={() => navigate(item.jobId)}>查看结果</Button>
  }

  const id = job?.designId ?? job?.artworkId
  const prompt = confirm && jobs?.find(item => item.jobId === confirm.job.jobId && item.attempt === confirm.job.attempt)
  const confirming = prompt && (confirm?.action === 'cancel' ? prompt.canCancel : prompt.canRetry && prompt.requiresConfirmation)
  return <>
    <SettingsSheet title="后台任务" icon={ListChecks} closeLabel="关闭后台任务" busy={busy} onClose={onClose}>
      <div className="image-jobs">
        {job ? <JobDetail key={job.jobId} job={job} target={target(job)} busy={busy} back={() => navigate()}
          buttons={actions(job, true)} apply={() => void run(job, 'apply')}
          locate={onLocate && id && !job.detached && canvasNames.has(job.canvasId) ? () => { onClose(); onLocate(job.canvasId, id) } : undefined} />
          : <>
            <div className="image-job-filters settings-segments" role="group" aria-label="筛选任务">
              {filters.map(([id, name]) => <button type="button" key={id} aria-pressed={filter === id} disabled={busy}
                onClick={() => { setFilter(id); setLimit(50); setError('') }}>{name}{!!groups[id].length && <span>{groups[id].length}</span>}</button>)}
            </div>
            <div className="settings-content" key={filter}>
              {groups[filter].length ? <ul className="settings-group image-job-list">
                {groups[filter].slice(0, limit).map(item => <li key={item.jobId}>
                  <button className="image-job-main" type="button" disabled={busy} onClick={() => navigate(item.jobId)}>
                    <JobIcon job={item} />
                    <span className="min-w-0">
                      <span className="image-job-title"><strong>{names[item.kind]}</strong><span>{item.prompt}</span></span>
                      <span className="image-job-meta">{target(item)} · {item.actor === 'ai' ? 'AI' : '用户'} · {date.format(item.createdAt)}</span>
                      <span className="image-job-state">
                        <JobStatus job={item} />
                        {item.error && <span title={item.error} className="truncate text-xs text-muted-foreground">{item.error}</span>}
                        {item.status === 'cancelled' && item.submitted && <span className="truncate text-xs text-muted-foreground">请求已发出，可能扣费</span>}
                        {item.status === 'running' && item.progress !== undefined &&
                          <progress aria-label="模型进度" max={100} value={item.progress} />}
                      </span>
                    </span>
                  </button>
                  <div className="image-job-actions">{actions(item)}</div>
                </li>)}
                {groups[filter].length > limit && <li className="justify-center py-2">
                  <Button size="sm" variant="ghost" onClick={() => setLimit(n => n + 50)}>显示更多任务</Button>
                </li>}
              </ul> : <div className="image-job-empty">
                {!jobs && !loadError ? <LoaderCircle className="size-7 animate-spin" aria-label="读取任务" /> : <>
                  <ListChecks className="size-8" />
                  <strong>{loadError ? '未能读取任务' : filter === 'all' ? '还没有后台任务' : '暂无符合条件的任务'}</strong>
                  {filter === 'all' && !loadError && <p>文生图、图生图和局部重绘的进度与结果都会显示在这里。</p>}
                </>}
              </div>}
            </div>
            <footer className="settings-footer">
              <span className="mr-auto text-xs text-muted-foreground">{paused
                ? '队列已暂停，恢复后将提交排队中的任务。' : '暂停后，已发出的请求仍会继续接收结果。'}</span>
              <Button size="sm" variant={paused ? 'default' : 'outline'} disabled={busy || !jobs || !!loadError}
                onClick={() => void togglePause()}>
                {paused ? <Play className="size-4" /> : <Pause className="size-4" />}{paused ? '恢复队列' : '暂停队列'}
              </Button>
            </footer>
          </>}
      </div>
      {(error || loadError) && <div className="settings-feedback flex items-center justify-between gap-2 text-red-700" role="alert">
        <span>{error || loadError}</span>
        {loadError && <Button variant="outline" size="sm" onClick={reload}>重新读取</Button>}
      </div>}
    </SettingsSheet>
    {confirm && prompt && confirming && <SettingsSheet title={confirm.action === 'retry' ? '确认重新提交？' : '确认取消任务？'}
      icon={CircleAlert} compact closeLabel="关闭确认" busy={false} onClose={() => setConfirm(undefined)}>
      <div className="settings-content">
        <p className="mb-2 truncate font-semibold">{prompt.prompt}</p>
        <p className="leading-relaxed">{confirm.action === 'retry'
          ? '此前的请求已发出，服务商可能已经扣费。请先核对服务商记录，重新提交可能再次收费。'
          : '取消会停止后续处理和写入。请求已经发出，服务商可能仍会生成图片并扣费。'}</p>
        {prompt.providerTaskId && <p className="settings-note select-text break-all">服务商任务 ID　{prompt.providerTaskId}</p>}
      </div>
      <footer className="settings-footer">
        <Button variant="outline" data-autofocus="true" onClick={() => setConfirm(undefined)}>返回</Button>
        <Button variant={confirm.action === 'cancel' ? 'destructive' : 'default'} onClick={() => void run(prompt, confirm.action, true)}>
          {confirm.action === 'retry' ? '确认重新提交' : '确认取消'}
        </Button>
      </footer>
    </SettingsSheet>}
  </>
}

function JobIcon({ job }: { job: ImageJob }) {
  const Icon = icons[job.kind]
  return <span className="image-job-icon" data-kind={job.kind}><Icon aria-hidden="true" className="size-5" /></span>
}

function JobStatus({ job }: { job: ImageJob }) {
  const Icon = job.status === 'queued' ? Clock3 : job.status === 'running' ? LoaderCircle : needsReview(job) ? CircleAlert
    : job.status === 'completed' ? Check : X
  return <span className="image-job-status" data-status={readyToApply(job) ? 'running' : job.status}>
    <Icon className={'size-3.5' + (job.status === 'running' ? ' animate-spin' : '')} />{phase(job)}
  </span>
}

function JobDetail({ job, target, busy, back, buttons, apply, locate }: {
  job: ImageJob; target: string; busy: boolean; back(): void; buttons: ReactNode; apply(): void; locate?: () => void
}) {
  const [image, setImage] = useState<ImageJobPreview>()
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  async function save() {
    if (saving || !image || job.kind === 'redraw') return
    setSaving(true)
    setNotice('')
    try {
      const path = await window.studio.saveImage(image.src, '出图-' + job.createdAt + '.png')
      if (path) setNotice('已保存到 ' + path)
    } catch (cause) { setNotice(message(cause)) }
    finally { setSaving(false) }
  }
  useEffect(() => {
    if (job.status !== 'completed') return
    let current = true
    setError('')
    window.studio.previewImageJob(job.jobId).then(preview => {
      if (current) setImage(preview)
    }).catch(cause => { if (current) setError(message(cause)) })
    return () => { current = false }
  }, [job.jobId, job.status, reload])
  return <>
    <div className="image-job-toolbar">
      <Button variant="ghost" size="sm" disabled={busy} onClick={back}><ArrowLeft className="size-4" />任务列表</Button>
      <div className="ml-auto flex shrink-0 items-center gap-3" role="status"><JobStatus job={job} />{buttons}</div>
    </div>
    <div className="settings-content image-job-detail">
      {active(job) && <progress className="image-job-progress" aria-label="任务进度" max={100} value={job.progress} />}
      {job.status === 'completed' && <div className="image-job-preview checkerboard">
        {image ? <img src={image.src} alt={names[job.kind] + '结果'} draggable={false} /> : error ? <div className="m-3 space-y-2 text-center">
          <p role="alert" className="break-words text-red-700">{error}</p>
          <Button size="sm" variant="outline" onClick={() => setReload(value => value + 1)}>重新加载</Button>
        </div> : <LoaderCircle className="size-6 animate-spin text-primary" aria-label="正在读取预览" />}
      </div>}
      <div className="settings-group">
        <div className="image-job-heading">
          <JobIcon job={job} />
          <div className="min-w-0">
            <strong>{names[job.kind]}</strong>
            {image && <span className="ml-2 text-xs text-muted-foreground">{image.width} × {image.height} px</span>}
            <p className="image-job-meta" title={target}>{target}</p>
          </div>
        </div>
        <p className="image-job-prompt">{job.prompt}</p>
        <div className="image-job-about">
          <span>{job.model}</span>
          <span>{job.actor === 'ai' ? 'AI' : '用户'} · {date.format(job.createdAt)}{job.attempt > 1 && ' · 第 ' + job.attempt + ' 次'}</span>
        </div>
        {job.providerTaskId && <p className="select-text break-all py-2 text-xs text-muted-foreground">服务商任务 ID　{job.providerTaskId}</p>}
      </div>
      {job.error && <p className="mt-3 break-words text-red-700" role="alert">{job.error}</p>}
      {job.detached ? <p className="settings-note">目标已删除，仅保留结果。</p>
        : job.status === 'uncertain' ? <p className="settings-note">请求已发出，应用不会自动重新提交。请先核对服务商记录。</p>
        : job.submitted && (job.status === 'cancelled' || active(job)) ? <p className="settings-note">请求已发出。取消会停止后续处理和写入，服务商可能仍会生成图片并扣费。</p>
          : readyToApply(job) ? <p className="settings-note">结果尚未写入。应用只会更新目标图层的选区。</p>
            : job.kind === 'version' && image && <p className="settings-note">已另存为图片新版本。可以在原图的「版本」中切换。</p>}
      {notice && <p className="settings-note select-text break-all" role="status">{notice}</p>}
    </div>
    {image && (locate || readyToApply(job) || job.kind !== 'redraw') && <footer className="settings-footer">
      {job.kind !== 'redraw' && <Button size="sm" variant={locate ? 'outline' : 'default'} className="mr-auto" disabled={saving} onClick={save}>
        <Download className="size-4" />另存图片
      </Button>}
      {locate && <Button size="sm" variant="outline" disabled={busy} onClick={locate}>
        <LocateFixed className="size-4" />{job.kind === 'generate' ? '在画布中查看' : job.designId ? '定位设计稿' : '定位原图'}
      </Button>}
      {readyToApply(job) && <Button size="sm" disabled={busy} onClick={apply}>应用结果<ArrowRight className="size-4" /></Button>}
    </footer>}
  </>
}
