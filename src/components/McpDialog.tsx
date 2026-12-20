import { useEffect, useState } from 'react'
import { Copy, LoaderCircle, Plug } from 'lucide-react'
import type { McpStatus } from '@/types'
import { Button } from './ui/button'
import { SettingsSheet } from './SettingsSheet'

type CopyTarget = 'codex' | 'token' | 'address'
const copied = { codex: '已复制 Codex 配置', token: '已复制 MCP 访问令牌', address: '已复制服务地址' }

export function McpDialog({ onClose }: { onClose(): void }) {
  const [status, setStatus] = useState<McpStatus>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let closed = false
    setError('')
    window.studio.getMcpStatus().then(value => { if (!closed) setStatus(value) })
      .catch(() => { if (!closed) setError('读取 MCP 服务状态失败') })
    return () => { closed = true }
  }, [attempt])

  const toggle = async () => {
    if (!status || busy) return
    setBusy(true)
    setMessage('')
    setError('')
    try { setStatus(await window.studio.setMcpEnabled(!status.running)) }
    catch { setError('修改 MCP 服务状态失败，请重试') }
    finally { setBusy(false) }
  }
  const copy = async (format: CopyTarget) => {
    if (!status?.running || busy) return
    setMessage('')
    setError('')
    try {
      if (format === 'address') await navigator.clipboard.writeText(status.url)
      else await window.studio.copyMcpConnection(format)
      setMessage(copied[format])
    } catch { setError(format === 'address' ? '复制失败，可选择上方地址手动复制' : '复制失败，请确认 MCP 服务已启动') }
  }

  return <SettingsSheet title="Agent 接入（MCP）" icon={Plug} closeLabel="关闭 MCP 设置" busy={busy} onClose={onClose}>
    <div className="settings-content">
      <div className="settings-group">
        <div className="flex flex-wrap items-center justify-between gap-2 py-3">
          <div role="status" className="flex items-center gap-2 font-medium">
            <span className={`size-2 rounded-full ${status?.running ? 'bg-emerald-500' : 'bg-black/25'}`} />
            {status ? (status.running ? 'MCP 服务运行中' : 'MCP 服务已关闭') : (error ? '状态未知' : '正在读取服务状态…')}
          </div>
          {!status && error ? <Button size="sm" variant="outline" onClick={() => setAttempt(value => value + 1)}>重试</Button>
            : <Button size="sm" variant={status?.running ? 'outline' : 'default'} onClick={toggle} disabled={!status || busy}>
              {busy && <LoaderCircle className="size-3.5 animate-spin" />}
              {status?.running ? '停止服务' : '启动服务'}
            </Button>}
        </div>
      </div>
      <p className="settings-note">本机 Agent 可以管理画布、导入图片、编辑和导出设计稿。AI 能读取当前图层和选区。你和 AI 可以同时编辑不同层，同层冲突时，AI 的方案会放入「AI 备选」。点「手动接管」可暂停 AI 修改本稿。调用已配置的模型生成图片可能产生费用。</p>
      {status?.running && <>
        <section className="settings-section" aria-labelledby="mcp-client-title">
          <h3 id="mcp-client-title">客户端连接</h3>
          <div className="settings-group">
            <div className="flex flex-wrap items-center justify-between gap-2 py-3 max-[499px]:flex-col max-[499px]:items-stretch">
              <label htmlFor="mcp-url">Streamable HTTP 地址</label>
              <div className="flex min-w-0 items-center justify-end gap-1 max-[499px]:justify-between">
                <input id="mcp-url" readOnly value={status.url} onFocus={event => event.currentTarget.select()}
                  className="h-7 w-[28ch] min-w-0 rounded bg-transparent text-right font-mono text-xs text-muted-foreground focus-visible:outline-primary max-[499px]:text-left" />
                <Button variant="ghost" size="icon" className="size-7 shrink-0 text-primary" aria-label="复制服务地址" title="复制服务地址" disabled={busy}
                  onClick={() => copy('address')}><Copy className="size-3.5" /></Button>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 py-3">
              <span>Bearer 令牌</span>
              <Button variant="outline" size="sm" onClick={() => copy('token')} disabled={busy}><Copy className="size-3.5" />复制访问令牌</Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 py-3">
              <span>Codex</span>
              <Button variant="outline" size="sm" onClick={() => copy('codex')} disabled={busy}><Copy className="size-3.5" />复制 Codex 配置</Button>
            </div>
          </div>
          <p className="settings-note">Codex 配置已包含令牌。其他客户端请填写服务地址和访问令牌。仅在受信任的客户端中使用。</p>
        </section>
      </>}
      {(error || status?.error) && <p role="alert" className="mt-3 break-words text-xs text-red-700">{error || status?.error}</p>}
    </div>
    <footer className="settings-footer">
      <span role="status" className="mr-auto text-xs text-emerald-700">{message}</span>
      <Button size="sm" disabled={busy} onClick={onClose}>完成</Button>
    </footer>
  </SettingsSheet>
}
