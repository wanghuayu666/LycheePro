/**
 * 设置 → 执行 Agent：列表 + 编辑（Hermes API / ACP），测试连接、设为默认、删除。
 * API Key 只经主进程保存（safeStorage），界面不回显；留空表示不修改。
 */
import { useEffect, useMemo, useState } from 'react'
import { CheckCircle2, KeyRound, Laptop, Loader2, Plug, Plus, RefreshCw, Save, Search, Star, Trash2 } from 'lucide-react'
import type { AgentConfig, AgentDriver, AgentStatus } from '@shared/types'
import { lzx } from '@/lib/bridge'
import { cn } from '@/lib/cn'
import { errorText } from '@/lib/format'
import { agentConn, DRIVER_LABEL } from '@/chat/logic'
import { useAgents } from '@/store/stores'
import { BrandLogo, brandForAgent } from '@/ui/BrandLogo'
import { Button } from '@/ui/Button'
import { NumberStepper } from '@/ui/Controls'
import { ConfirmDialog } from '@/ui/Dialog'
import { Field, TextInput } from '@/ui/Field'
import { SegmentedControl } from '@/ui/SegmentedControl'
import { Select } from '@/ui/Select'
import { StatusDot } from '@/ui/Status'
import { Card, Notice, PanelHeader, SwitchRow } from './parts'

const NEW_ID = '__new__'

interface Draft {
  id: string
  name: string
  driver: AgentDriver
  role: string
  enabled: boolean
  isDefault: boolean
  baseUrl: string
  apiKey: string
  keySource: 'manual' | 'local'
  model: string
  permission: NonNullable<AgentConfig['permission']>
  profile: string
  cwd: string
  reasoning: NonNullable<AgentConfig['reasoning']>
  command: string
  args: string
  concurrency: number
  timeoutSec: number
}

function toDraft(a: AgentConfig | null): Draft {
  const driver = a?.driver ?? 'acp'
  return {
    id: a?.id ?? '',
    name: a?.name ?? '',
    driver,
    role: a?.role ?? '',
    enabled: a?.enabled !== false,
    isDefault: a?.isDefault === true,
    baseUrl: a?.baseUrl ?? '',
    apiKey: '',
    keySource: 'manual',
    model: a?.model ?? '',
    permission: a?.permission ?? 'allow_once',
    profile: a?.profile ?? '',
    cwd: a?.cwd ?? '',
    reasoning: a?.reasoning ?? 'profile',
    command: a?.command ?? '',
    args: (a?.args ?? []).join(' '),
    concurrency: a?.concurrency ?? (driver === 'acp' ? 2 : 1),
    timeoutSec: a?.timeoutSec ?? 3600
  }
}

/** 草稿 → 保存请求（只带该驱动用得到的字段；apiKey 为空表示不修改） */
export function draftToConfig(d: Draft, prev: AgentConfig | null): AgentConfig & { apiKey?: string } {
  const base: AgentConfig = {
    id: d.id || crypto.randomUUID(),
    name: d.name.trim() || '未命名 Agent',
    driver: d.driver,
    role: d.role.trim(),
    enabled: d.enabled,
    isDefault: d.isDefault,
    hasApiKey: prev?.hasApiKey,
    model: d.model.trim() || undefined,
    permission: d.permission,
    concurrency: d.concurrency,
    timeoutSec: d.timeoutSec
  }
  if (d.driver === 'hermes-api') {
    return {
      ...base,
      baseUrl: d.baseUrl.trim(),
      ...(d.keySource === 'manual' && d.apiKey.trim() ? { apiKey: d.apiKey.trim() } : {})
    }
  }
  return {
    ...base,
    profile: d.profile.trim() || undefined,
    cwd: d.cwd.trim() || undefined,
    reasoning: d.reasoning,
    command: d.command.trim() || undefined,
    args: d.args.trim() ? d.args.trim().split(/\s+/) : undefined
  }
}

const PERMISSION_OPTIONS = [
  { value: 'allow_once' as const, label: '自动允许一次' },
  { value: 'ask' as const, label: '每次询问' },
  { value: 'allow_always' as const, label: '始终允许' }
]

export function AgentsPanel() {
  const agents = useAgents((s) => s.agents)
  const status = useAgents((s) => s.status)
  const load = useAgents((s) => s.load)
  const [selectedId, setSelectedId] = useState('')
  const [draft, setDraft] = useState<Draft>(() => toDraft(null))
  const [busy, setBusy] = useState<string | null>(null)
  const [hint, setHint] = useState<string>()
  const [error, setError] = useState<string>()
  const [test, setTest] = useState<{ tone: 'ok' | 'error' | 'warn'; head: string; text: string }>()
  const [confirmDelete, setConfirmDelete] = useState(false)

  const isNew = selectedId === NEW_ID
  const selected = useMemo(() => agents.find((a) => a.id === selectedId) ?? null, [agents, selectedId])

  useEffect(() => {
    void load()
  }, [load])
  useEffect(() => {
    if (!selectedId && agents.length > 0) setSelectedId((agents.find((a) => a.isDefault) ?? agents[0]!).id)
  }, [agents, selectedId])
  // 切换 Agent 时重置草稿；同一 Agent 的状态刷新不覆盖正在编辑的内容
  useEffect(() => {
    if (isNew) return
    setDraft(toDraft(selected))
    setTest(undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, isNew, Boolean(selected)])

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }))

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key)
    setError(undefined)
    setHint(undefined)
    try {
      await fn()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const save = async (): Promise<string> => {
    const saved = await lzx().agents.save(draftToConfig(draft, selected))
    await load()
    setDraft((d) => ({ ...d, id: saved.id, apiKey: '' }))
    setSelectedId(saved.id)
    return saved.id
  }

  const onSave = () =>
    run('save', async () => {
      await save()
      setHint(`已保存「${draft.name || '未命名 Agent'}」`)
    })

  const onTest = () =>
    run('test', async () => {
      setTest(undefined)
      const id = await save()
      const st = await lzx().agents.test(id)
      setTest(testResult(st))
    })

  const onDetectHermes = () =>
    run('detect', async () => {
      const info = await lzx().agents.detectLocalHermes()
      if (!info) {
        setError('没有找到本机 ~/.hermes/.env，请确认本机已安装 Hermes，或改用手动填写')
        return
      }
      setDraft((d) => ({ ...d, baseUrl: info.baseUrl || d.baseUrl || 'http://127.0.0.1:8642', keySource: 'local', apiKey: '' }))
      setHint(`已获取本机 Hermes 地址 ${info.baseUrl ?? '（使用默认地址）'}${info.hasKey ? '；API Key 由主进程在本机读取，不在界面显示' : '；.env 里没有 API_SERVER_KEY'}。记得保存。`)
    })

  const onDetectDsh = () =>
    run('dsh', async () => {
      const p = await lzx().agents.detectDsh()
      if (p) {
        set('command', p)
        setHint(`已找到 dsh：${p}`)
      } else setError('没有找到 dsh：请确认已安装 DeepSeek Harness，或手动填写启动器路径')
    })

  const onDelete = () =>
    run('delete', async () => {
      if (!selected) return
      await lzx().agents.remove(selected.id)
      setSelectedId('')
      await load()
      setHint(`已删除「${selected.name}」`)
    })

  const startNew = () => {
    setSelectedId(NEW_ID)
    setDraft(toDraft(null))
    setTest(undefined)
    setHint(undefined)
    setError(undefined)
  }

  return (
    <div className="flex flex-col gap-5 animate-veil-in">
      <PanelHeader
        title="执行 Agent"
        desc="网页 AI 规划出的任务单，由这里的执行端真实执行并回传汇报"
        right={
          <>
            <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => void run('refresh', load)}>
              <RefreshCw className={cn(busy === 'refresh' && 'animate-spin')} /> 刷新
            </Button>
            <Button size="sm" variant="secondary" onClick={startNew}>
              <Plus /> 添加执行 Agent
            </Button>
          </>
        }
      />
      {hint && <Notice tone="ok">{hint}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}

      <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-soft">
        {agents.length === 0 ? (
          <p className="px-4 py-6 text-center text-[13px] text-ink-muted">暂无执行 Agent，点右上角「添加执行 Agent」</p>
        ) : (
          <ul className="divide-y divide-line">
            {agents.map((a) => {
              const st = status[a.id]
              return (
                <li key={a.id}>
                  <button type="button" onClick={() => setSelectedId(a.id)} className={cn('press flex w-full items-center gap-3 px-4 py-3 text-left transition-colors', a.id === selectedId ? 'bg-active' : 'hover:bg-hover/60')}>
                    <BrandLogo brand={brandForAgent(a)} px={30} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-[13.5px] font-medium text-ink">{a.name}</span>
                        {a.isDefault && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-accent-50 px-1.5 text-[10.5px] font-medium text-accent-700">
                            <Star className="size-2.5" aria-hidden /> 默认
                          </span>
                        )}
                        {!a.enabled && <span className="rounded-full bg-sunken px-1.5 text-[10.5px] text-ink-muted">已停用</span>}
                      </span>
                      <span className="block truncate text-[11.5px] text-ink-muted">
                        {DRIVER_LABEL[a.driver]}
                        {a.driver === 'hermes-api' && a.baseUrl ? ` · ${a.baseUrl}` : ''}
                        {st?.text ? ` · ${st.text}` : ''}
                      </span>
                    </span>
                    <StatusDot status={agentConn(a, st)} />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {(selected || isNew) && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void onSave()
          }}
          className="flex flex-col gap-4"
        >
          <Card title={isNew ? '新建执行 Agent' : `编辑「${selected?.name}」`}>
            <div className="grid grid-cols-2 gap-3">
              <Field label="名称">
                <TextInput value={draft.name} onChange={(e) => set('name', e.target.value)} placeholder="例如：DeepSeek Harness" />
              </Field>
              <Field label="驱动类型">
                <Select<AgentDriver>
                  value={draft.driver}
                  onValueChange={(v) => setDraft((d) => ({ ...d, driver: v, concurrency: v === 'acp' ? 2 : 1 }))}
                  options={[
                    { value: 'hermes-api', label: DRIVER_LABEL['hermes-api'] },
                    { value: 'acp', label: DRIVER_LABEL.acp }
                  ]}
                  disabled={!isNew}
                  aria-label="驱动类型"
                />
              </Field>
            </div>
            <Field label="角色说明" hint="网页 AI 生成任务单时会参考这段说明来挑选执行端">
              <TextInput value={draft.role} onChange={(e) => set('role', e.target.value)} placeholder="例如：本机 Agent（Mac mini · 浏览器操控 / 电脑操控 / 联网搜索 / 编程）" />
            </Field>
            <SwitchRow label="启用" checked={draft.enabled} onChange={(v) => set('enabled', v)} />
            <SwitchRow
              label="设为默认执行端"
              hint={selected?.isDefault ? '当前默认。要换默认，请在另一个 Agent 上打开此开关并保存' : '输入框选「自动派单」且网页 AI 没有指定执行端时派给它'}
              checked={draft.isDefault}
              disabled={!!selected?.isDefault}
              onChange={(v) => set('isDefault', v)}
            />
          </Card>

          {draft.driver === 'hermes-api' && (
            <Card title="Hermes 连接">
              <SegmentedControl<'manual' | 'local'>
                fullWidth
                value={draft.keySource}
                onValueChange={(v) => (v === 'local' ? void onDetectHermes() : set('keySource', v))}
                options={[
                  { value: 'manual', label: '手动填写（远程 Hermes）', icon: <KeyRound /> },
                  { value: 'local', label: '本机 ~/.hermes/.env', icon: <Laptop /> }
                ]}
              />
              <div className="flex items-start gap-2">
                <Field label="API Server 地址" className="flex-1" hint="远程 Hermes 填它的地址；本机 Hermes 可点「自动获取本机」">
                  <TextInput value={draft.baseUrl} onChange={(e) => set('baseUrl', e.target.value)} placeholder="http://127.0.0.1:8642" spellCheck={false} className="font-mono text-[12.5px]" />
                </Field>
                <Button variant="secondary" className="mt-[27px]" disabled={busy !== null} onClick={() => void onDetectHermes()}>
                  {busy === 'detect' ? <Loader2 className="animate-spin" /> : <Laptop />} 自动获取本机
                </Button>
              </div>
              {draft.keySource === 'manual' ? (
                <Field label="API Key（API_SERVER_KEY）" hint="只经主进程加密保存，界面不会回显；留空表示不修改">
                  <div className="relative">
                    <TextInput
                      type="password"
                      autoComplete="off"
                      value={draft.apiKey}
                      onChange={(e) => set('apiKey', e.target.value)}
                      placeholder={selected?.hasApiKey ? '已保存（留空不修改）' : '填写远程 Hermes 的 API Key'}
                      spellCheck={false}
                      className="pr-20 font-mono text-[12.5px]"
                    />
                    {selected?.hasApiKey && !draft.apiKey && (
                      <span className="pointer-events-none absolute top-1/2 right-2.5 inline-flex -translate-y-1/2 items-center gap-1 rounded-full bg-status-online/10 px-2 py-0.5 text-[11px] font-medium text-status-online-ink">
                        <CheckCircle2 className="size-3" aria-hidden /> 已保存
                      </span>
                    )}
                  </div>
                </Field>
              ) : (
                <p className="rounded-xl bg-sunken/60 px-3 py-2 text-[12px] leading-[18px] text-ink-secondary">
                  API Key 由主进程在执行时读取本机 <code className="font-mono text-[11px] text-ink">~/.hermes/.env</code>，不经过界面。
                </p>
              )}
              <div className="grid grid-cols-2 gap-3">
                <Field label="模型（可选）">
                  <TextInput value={draft.model} onChange={(e) => set('model', e.target.value)} placeholder="hermes-agent" spellCheck={false} className="font-mono text-[12.5px]" />
                </Field>
                <Field label="危险命令">
                  <Select value={draft.permission} onValueChange={(v) => set('permission', v)} options={PERMISSION_OPTIONS} aria-label="危险命令策略" />
                </Field>
              </div>
            </Card>
          )}

          {draft.driver === 'acp' && (
            <Card title="DeepSeek Harness（ACP）">
              <div className="grid grid-cols-2 gap-3">
                <Field label="Profile（可选）" hint="留空使用 dsh 自己的默认 profile">
                  <TextInput value={draft.profile} onChange={(e) => set('profile', e.target.value)} placeholder="留空 = 默认" spellCheck={false} className="font-mono text-[12.5px]" />
                </Field>
                <Field label="模型（provider/model，可选）" hint="留空用 profile 默认模型">
                  <TextInput value={draft.model} onChange={(e) => set('model', e.target.value)} placeholder="provider/model" spellCheck={false} className="font-mono text-[12.5px]" />
                </Field>
              </div>
              <Field label="工作目录" hint="任务默认在这里执行；留空 = ~/荔枝/workspace">
                <TextInput value={draft.cwd} onChange={(e) => set('cwd', e.target.value)} placeholder="~/荔枝/workspace" spellCheck={false} className="font-mono text-[12.5px]" />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="推理强度">
                  <Select
                    value={draft.reasoning}
                    onValueChange={(v) => set('reasoning', v)}
                    options={[
                      { value: 'profile', label: '跟随 profile' },
                      { value: 'low', label: '低' },
                      { value: 'medium', label: '中' },
                      { value: 'high', label: '高' }
                    ]}
                    aria-label="推理强度"
                  />
                </Field>
                <Field label="工具权限请求">
                  <Select value={draft.permission} onValueChange={(v) => set('permission', v)} options={PERMISSION_OPTIONS} aria-label="工具权限请求" />
                </Field>
              </div>
              <div className="flex items-start gap-2">
                <Field label="dsh 启动器路径（可选）" className="flex-1">
                  <TextInput value={draft.command} onChange={(e) => set('command', e.target.value)} placeholder="留空自动探测（PATH 或 DeepSeek Harness.app）" spellCheck={false} className="font-mono text-[12.5px]" />
                </Field>
                <Button variant="secondary" className="mt-[27px]" disabled={busy !== null} onClick={() => void onDetectDsh()}>
                  {busy === 'dsh' ? <Loader2 className="animate-spin" /> : <Search />} 自动探测
                </Button>
              </div>
              <Field label="附加参数（可选）" hint="空格分隔，追加在启动命令后">
                <TextInput value={draft.args} onChange={(e) => set('args', e.target.value)} placeholder="例如：acp --stdio" spellCheck={false} className="font-mono text-[12.5px]" />
              </Field>
            </Card>
          )}

          <Card title="运行">
            <div className="grid grid-cols-2 gap-3">
              <Field label="并发任务数">
                <NumberStepper value={draft.concurrency} onChange={(v) => set('concurrency', v)} min={1} max={8} aria-label="并发任务数" />
              </Field>
              <Field label="单任务超时">
                <NumberStepper value={draft.timeoutSec} onChange={(v) => set('timeoutSec', v)} min={60} max={86400} step={300} suffix="秒" aria-label="单任务超时" />
              </Field>
            </div>
          </Card>

          {test && <Notice tone={test.tone}>{`${test.head} · ${test.text}`}</Notice>}

          <div className="flex flex-wrap items-center justify-between gap-2">
            {!isNew && selected ? (
              <Button variant="danger" size="sm" disabled={busy !== null} onClick={() => setConfirmDelete(true)}>
                <Trash2 /> 删除
              </Button>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => void onTest()}>
                {busy === 'test' ? <Loader2 className="animate-spin" /> : <Plug />} 测试连接
              </Button>
              <Button type="submit" size="sm" variant="primary" disabled={busy !== null}>
                {busy === 'save' ? <Loader2 className="animate-spin" /> : <Save />} 保存
              </Button>
            </div>
          </div>
        </form>
      )}

      <ConfirmDialog
        open={confirmDelete}
        title={`删除执行 Agent「${selected?.name ?? ''}」？`}
        description="删除后网页 AI 不会再把任务派给它；已完成的任务记录会保留。"
        confirmText="删除"
        danger
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => {
          setConfirmDelete(false)
          void onDelete()
        }}
      />
    </div>
  )
}

/** 「测试连接」结果：完整检测（线路 → 模型）后的状态，带模型名与耗时；原始说明全部保留 */
function testResult(st: AgentStatus): { tone: 'ok' | 'error' | 'warn'; head: string; text: string } {
  const detail = st.text || (st.online ? '连接正常' : '连接失败')
  const parts: string[] = []
  if (st.model) parts.push(`模型 ${st.model}`)
  if (st.latencyMs !== undefined) parts.push(`耗时 ${(st.latencyMs / 1000).toFixed(1)} 秒`)
  const meta = parts.length ? `${parts.join(' · ')} · ` : ''
  if (st.health === 'model_ok') return { tone: 'ok', head: '模型正常', text: meta + detail }
  if (st.health === 'error') return { tone: 'error', head: `检测失败${st.healthError ? `：${st.healthError}` : ''}`, text: meta + detail }
  if (st.health === 'line' || st.health === 'checking') return { tone: 'warn', head: '线路通，模型未验证', text: meta + detail }
  if (st.health === 'unconfigured') return { tone: 'warn', head: '未配置或已停用', text: detail }
  return st.online ? { tone: 'ok', head: '连接正常', text: detail } : { tone: 'error', head: '连接失败', text: detail }
}
