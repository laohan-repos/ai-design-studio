import { useEffect, useState, type ReactNode, type RefObject } from 'react'
import { ChevronDown, ChevronRight, LayoutGrid, PanelLeft, Plug, Plus, Search, Settings2, X } from 'lucide-react'
import icon from '@/assets/chutu-app-icon.png'
import type { InfiniteCanvasRecord, McpStatus } from '@/types'

type Props = {
  canvases: InfiniteCanvasRecord[]
  activeId: string
  expanded: string[]
  drawer: boolean
  collapsed: boolean
  search: RefObject<HTMLInputElement>
  mcpOpen: boolean
  onToggleSidebar(): void
  onNew(): void
  onOpen(id: string): void
  onExpand(id: string): void
  onMenu(id: string, x: number, y: number): void
  onSettings(): void
  onMcp(): void
  renderGroups(id: string): ReactNode
}

const calendarDate = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' })

function formatTime(timestamp: number) {
  const distance = Date.now() - timestamp
  if (distance < 60_000) return '刚刚'
  if (distance < 3_600_000) return `${Math.floor(distance / 60_000)} 分钟前`
  if (distance < 86_400_000) return `${Math.floor(distance / 3_600_000)} 小时前`
  return calendarDate.format(timestamp)
}

export function WorkspaceSidebar({ canvases, activeId, expanded, drawer, collapsed, search, mcpOpen, onToggleSidebar,
  onNew, onOpen, onExpand, onMenu, onSettings, onMcp, renderGroups }: Props) {
  const [query, setQuery] = useState('')
  const [service, setService] = useState<McpStatus>()
  const keyword = query.trim().toLowerCase()
  const visible = keyword ? canvases.filter(item => item.name.toLowerCase().includes(keyword)) : canvases

  useEffect(() => {
    if (mcpOpen) return
    let current = true
    window.studio.getMcpStatus().then(value => { if (current) setService(value) }).catch(() => {})
    return () => { current = false }
  }, [mcpOpen])

  useEffect(() => { setQuery('') }, [activeId])

  return <>
    {drawer && <button className="sidebar-scrim" tabIndex={-1} aria-label="关闭画布列表" onClick={onToggleSidebar} />}
    <aside id="canvas-list" aria-label="画布列表" className="workspace-sidebar" data-drawer={drawer} data-collapsed={collapsed}>
      <div className="sidebar-brand drag-region">
        <img src={icon} draggable={false} alt="" />出图
        <button className="chrome-icon ml-auto" title="收起画布列表" aria-label="收起画布列表" onClick={onToggleSidebar}>
          <PanelLeft className="hidden md:block" /><X className="md:hidden" />
        </button>
      </div>
      <div className="sidebar-search">
        <Search className="size-[15px]" />
        <input ref={search} aria-label="搜索画布" placeholder="搜索画布" value={query} spellCheck={false}
          onChange={event => setQuery(event.target.value)} onKeyDown={event => {
            if (event.key === 'Escape' && query) { setQuery(''); event.stopPropagation() }
            if (event.key === 'Enter' && visible.length === 1) { onOpen(visible[0].id); setQuery(''); search.current?.blur() }
          }} />
        {query ? <button aria-label="清除搜索" onClick={() => { setQuery(''); search.current?.focus() }}><X className="size-3.5" /></button>
          : <kbd>{window.studio.platform === 'darwin' ? '⌘F' : 'Ctrl F'}</kbd>}
      </div>
      <div className="sidebar-heading">
        <h2>{keyword ? '搜索结果' : '我的画布'}</h2>
        <button className="sidebar-new" onClick={onNew} title="新建画布" aria-label="新建画布"><Plus className="size-[15px]" />新建</button>
      </div>
      <div className="sidebar-list">
        {visible.map(canvas => {
          const active = canvas.id === activeId
          const open = expanded.includes(canvas.id)
          return <div key={canvas.id}>
            <div className="sidebar-document" data-active={active} onContextMenu={event => {
              event.preventDefault()
              onMenu(canvas.id, event.clientX, event.clientY)
            }}>
              <button className="sidebar-document-title" aria-current={active ? 'page' : undefined} title={canvas.name}
                onClick={() => onOpen(canvas.id)} onKeyDown={event => {
                  if ((event.key === 'ArrowLeft' && open) || (event.key === 'ArrowRight' && !open)) onExpand(canvas.id)
                }}>
                <span className="sidebar-thumbnail">{canvas.coverSrc
                  ? <img src={canvas.coverSrc} loading="lazy" decoding="async" draggable={false} alt="" />
                  : <LayoutGrid className="size-[17px]" />}</span>
                <span className="min-w-0">
                  <span className="block truncate text-[13px] font-medium">{canvas.name}</span>
                  <span className="sidebar-document-meta">{canvas.artworkCount} 张图片<span>·</span>
                    {canvas.designCount ? canvas.designCount + ' 份设计稿' : formatTime(canvas.updatedAt)}</span>
                </span>
              </button>
              <button className="sidebar-expand" aria-label={`${open ? '收起' : '展开'}「${canvas.name}」的作品`} aria-expanded={open} onClick={() => onExpand(canvas.id)}>
                {open ? <ChevronDown /> : <ChevronRight />}
              </button>
            </div>
            {open && renderGroups(canvas.id)}
          </div>
        })}
        {!visible.length && <p className="px-2 pt-7 text-center text-xs text-muted-foreground">{keyword ? '没有匹配的画布' : '还没有画布'}</p>}
      </div>
      <footer className="sidebar-settings" aria-label="设置">
        <button onClick={onSettings}><Settings2 />模型配置</button>
        <button onClick={onMcp} aria-label="Agent 接入（MCP）"><Plug />MCP 接入
          {service && <span className="service-state" data-running={service.running}>{service.error ? '异常' : service.running ? '运行中' : '未开启'}</span>}
        </button>
      </footer>
    </aside>
  </>
}
