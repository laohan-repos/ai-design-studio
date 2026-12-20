import { useLayoutEffect, useState, type ReactNode } from 'react'
import { CheckCircle2, CircleAlert, Eye, EyeOff, ImageIcon, LoaderCircle, PlugZap, SlidersHorizontal, WandSparkles } from 'lucide-react'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { SettingsSheet } from './SettingsSheet'
import { createModelConfig, imageEndpoint, modelPresets, normalizeModelConfig, openaiImageModels, proxyRules } from '@/lib/models'
import type { ModelConfig, ModelTestResult } from '@/types'

type Props = { open: boolean; models: ModelConfig[]; onClose(): void; onSave(models: ModelConfig[]): Promise<void> }
const tasks = [
  { type: 'text-to-image', title: '文生图', icon: WandSparkles },
  { type: 'image-to-image', title: '图生图', icon: ImageIcon },
] as const

function validationError(model: ModelConfig) {
  if (!model.name.trim()) return { field: 'model-name', message: '请填写显示名称' }
  if (!model.model.trim()) return { field: 'model-id', message: '请填写模型 ID' }
  if (!model.baseUrl.trim()) return { field: 'model-base-url', message: '请填写 API 完整地址' }
  if (model.provider === 'openai' && model.proxyEnabled) {
    try { proxyRules(model.proxyUrl || '') }
    catch (error) { return { field: 'model-proxy-url', message: error instanceof Error ? error.message : '代理配置无效' } }
  }
}

export function ModelDialog({ open, ...props }: Props) {
  // The startup read can finish while the settings sheet is already open.
  return open ? <ModelSettings key={props.models.map(model => model.id).join(',')} {...props} /> : null
}

function ModelSettings({ models, onClose, onSave }: Omit<Props, 'open'>) {
  const [drafts, setDrafts] = useState(() => tasks.map(({ type }) => {
    const saved = models.find(model => model.taskType === type)
    return saved ? normalizeModelConfig(saved) : createModelConfig(type)
  }))
  const [selected, setSelected] = useState(0)
  const [showKey, setShowKey] = useState(false)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<{ message: string; field?: string }>()
  const [testResult, setTestResult] = useState<ModelTestResult>()
  const current = drafts[selected]
  const official = current.provider === 'openai'

  useLayoutEffect(() => {
    if (saveError?.field) document.getElementById(saveError.field)?.focus()
  }, [saveError])

  const selectTask = (index: number) => {
    setSelected(index)
    setTestResult(undefined)
    setSaveError(undefined)
    setShowKey(false)
  }
  const update = (patch: Partial<ModelConfig>) => {
    setTestResult(undefined)
    setSaveError(undefined)
    setDrafts(list => list.map((model, index) => index === selected ? { ...model, ...patch } : model))
  }
  const changeProvider = (provider: ModelConfig['provider']) => {
    if (provider === current.provider) return
    setShowKey(false)
    if (provider === 'compatible') { update({ provider }); return }
    const preset = modelPresets[provider]
    update({ provider, baseUrl: imageEndpoint(preset.baseUrl, current.taskType), model: preset.model, apiKey: '' })
  }
  const save = async () => {
    if (saving || testing) return
    for (const [index, draft] of drafts.entries()) {
      const error = validationError(draft)
      if (error) {
        selectTask(index)
        setSaveError(error)
        return
      }
    }
    setSaving(true)
    setSaveError(undefined)
    try { await onSave(drafts.map(normalizeModelConfig)) }
    catch (error) { setSaveError({ message: error instanceof Error ? error.message : '模型配置保存失败，请重试' }) }
    finally { setSaving(false) }
  }
  const testConnection = async () => {
    setTesting(true)
    setSaveError(undefined)
    setTestResult(undefined)
    try { setTestResult(await window.studio.testModel(current)) }
    catch (error) { setTestResult({ ok: false, modelFound: false, message: error instanceof Error ? error.message : '测试失败' }) }
    finally { setTesting(false) }
  }

  return <SettingsSheet title="模型配置" icon={SlidersHorizontal} closeLabel="关闭模型配置" busy={saving} onClose={onClose}>
    <form className="settings-form" onSubmit={event => { event.preventDefault(); void save() }}>
      <div className="settings-content">
        <fieldset disabled={saving || testing} className="min-w-0">
          <div role="group" aria-label="生成任务" className="settings-segments">
            {tasks.map(({ type, title, icon: Icon }, index) =>
              <button type="button" key={type} data-autofocus={selected === index} aria-pressed={selected === index} onClick={() => selectTask(index)}>
                <Icon className="size-4" aria-hidden="true" />{title}
              </button>)}
          </div>
          <section className="settings-section" aria-labelledby="service-settings">
            <h3 id="service-settings">模型服务</h3>
            <div className="settings-group">
              <Field label="服务类型" htmlFor="model-provider">
                <select id="model-provider" value={current.provider} onChange={e => changeProvider(e.target.value as ModelConfig['provider'])}>
                  <option value="openai">OpenAI 官方</option>
                  <option value="constreet">Constreet GPT-Image-2</option>
                  <option value="compatible">自定义 OpenAI Images 兼容接口</option>
                </select>
              </Field>
              <Field label="显示名称" htmlFor="model-name">
                <Input id="model-name" value={current.name} onChange={e => update({ name: e.target.value })} placeholder="例如 OpenAI Image" />
              </Field>
              <Field label="模型 ID" htmlFor="model-id">
                <Input id="model-id" value={current.model} onChange={e => update({ model: e.target.value })} spellCheck={false}
                  placeholder={official ? modelPresets.openai.model : 'gpt-image-2'} list={official ? 'openai-image-models' : undefined}
                  readOnly={current.provider === 'constreet'} />
              </Field>
            </div>
            {official && <>
              <datalist id="openai-image-models">{openaiImageModels.map(model => <option key={model} value={model} />)}</datalist>
              <p className="settings-note">可从建议列表选择，或填写账户已开通的图片模型 ID。</p>
            </>}
          </section>
          <section className="settings-section" aria-labelledby="connection-settings">
            <h3 id="connection-settings">连接与认证</h3>
            <div className="settings-group">
              <Field label="API 完整地址" htmlFor="model-base-url">
                <Input id="model-base-url" value={current.baseUrl} onChange={e => update({ baseUrl: e.target.value })} spellCheck={false}
                  placeholder={imageEndpoint(modelPresets.openai.baseUrl, current.taskType)} readOnly={official} title={current.baseUrl} />
              </Field>
              <Field label="API Key" htmlFor="model-api-key">
                <div className="relative">
                  <Input id="model-api-key" type={showKey ? 'text' : 'password'} value={current.apiKey}
                    autoComplete="off" spellCheck={false} onChange={e => update({ apiKey: e.target.value })}
                    placeholder={official ? '填写 OpenAI API Key' : '填写当前服务的 API Key'} className="pr-9" />
                  <button className="absolute inset-y-0 right-0 grid w-8 place-items-center rounded-md text-muted-foreground hover:text-primary"
                    type="button" onClick={() => setShowKey(value => !value)} aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}>
                    {showKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                </div>
              </Field>
            </div>
            <p className="settings-note">API Key 保存在本机，仅发送给所选服务。</p>
          </section>
          {official && <section className="settings-section" aria-label="网络代理">
            <div className="settings-group">
              <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3" htmlFor="model-proxy-enabled">
                使用代理
                <input id="model-proxy-enabled" type="checkbox" role="switch" checked={Boolean(current.proxyEnabled)}
                  className="h-5 w-[34px] shrink-0 cursor-pointer appearance-none rounded-full bg-black/20 p-0.5 transition-colors before:block before:size-4 before:rounded-full before:bg-white before:shadow-sm before:transition-transform checked:bg-primary checked:before:translate-x-[14px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  onChange={e => update({ proxyEnabled: e.target.checked })} />
              </label>
              {current.proxyEnabled && <Field label="代理地址" htmlFor="model-proxy-url">
                <Input id="model-proxy-url" value={current.proxyUrl || ''} onChange={e => update({ proxyUrl: e.target.value })}
                  placeholder="http://127.0.0.1:7890" spellCheck={false} />
              </Field>}
            </div>
            <p className="settings-note">{current.proxyEnabled
              ? '测试、生成和下载均使用此代理。支持 HTTP、HTTPS 和 SOCKS5。'
              : '当前直连 OpenAI。文生图和图生图可分别设置代理。'}</p>
          </section>}
        </fieldset>
      </div>
      {saveError ? <p role="alert" className="settings-feedback text-red-700">{saveError.message}</p>
        : testResult && <div role="status" className="settings-feedback">
          <p className={`flex items-start gap-1.5 ${!testResult.ok ? 'text-red-700' : testResult.modelFound ? 'text-emerald-700' : 'text-amber-700'}`}>
            {testResult.modelFound ? <CheckCircle2 className="size-4 shrink-0" /> : <CircleAlert className="size-4 shrink-0" />}
            <span>{testResult.message}{testResult.latencyMs !== undefined && ` · ${testResult.latencyMs} ms`}</span>
          </p>
          {testResult.proxySuggestion && <div className="mt-2 flex flex-wrap items-center gap-2">
            <span>本机代理 {testResult.proxySuggestion}</span>
            <Button type="button" size="sm" variant="outline" onClick={() => update({ proxyEnabled: true, proxyUrl: testResult.proxySuggestion })}>填入代理地址</Button>
          </div>}
        </div>}
      <footer className="settings-footer">
        <Button type="button" size="sm" variant="ghost" className="mr-auto gap-1.5 text-primary" onClick={testConnection}
          disabled={saving || testing || !current.baseUrl.trim() || !current.apiKey.trim() || !current.model.trim()}>
          {testing ? <LoaderCircle className="size-3.5 animate-spin" /> : <PlugZap className="size-3.5" />}{testing ? '正在测试…' : '测试连接'}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onClose} disabled={saving}>取消</Button>
        <Button type="submit" size="sm" disabled={saving || testing}>{saving ? '正在保存…' : '保存配置'}</Button>
      </footer>
    </form>
  </SettingsSheet>
}

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return <div className="settings-field"><label htmlFor={htmlFor}>{label}</label>{children}</div>
}
