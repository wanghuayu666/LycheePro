/**
 * 设置 → 网页 AI 账号：添加（平台 + 标签）、列表（状态、开关、显示 / 隐藏原网页、重载、删除）。
 * 每次添加都是全新独立登录环境；添加后自动在下方显示该平台登录页，由用户自己登录。
 */
import { clampLabel, customLabel, displayLabel } from '@shared/labels'
import { useEffect, useState, type KeyboardEvent } from 'react'
import { Eye, EyeOff, Globe, Loader2, LogIn, Plus, RotateCw, Trash2, UserRound } from 'lucide-react'
import { PLATFORMS, PLATFORM_HOME, PLATFORM_LABEL, type AccountInfo, type Platform } from '@shared/types'
import { lz, lzx } from '@/lib/bridge'
import { cn } from '@/lib/cn'
import { errorText } from '@/lib/format'
import { accountConn, accountStatusText } from '@/chat/logic'
import { useAccounts } from '@/store/stores'
import { BrandLogo } from '@/ui/BrandLogo'
import { Button } from '@/ui/Button'
import { SwitchPill } from '@/ui/Controls'
import { ConfirmDialog } from '@/ui/Dialog'
import { Field, TextInput } from '@/ui/Field'
import { NativeView } from '@/ui/NativeView'
import { Select } from '@/ui/Select'
import { StatusBadge } from '@/ui/Status'
import { Notice, PanelHeader } from './parts'

const host = (p: Platform) => new URL(PLATFORM_HOME[p]).hostname

function LabelEditor({ a }: { a: AccountInfo }) {
  const all = useAccounts((s) => s.accounts)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const custom = customLabel(a)
  const commit = () => {
    setEditing(false)
    const t = clampLabel(draft)
    // 清空 = 回到自动（登录邮箱前缀）
    if (t !== custom) void lz()?.accounts.rename(a.id, t)
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) commit()
    if (e.key === 'Escape') {
      setDraft(custom)
      setEditing(false)
    }
  }
  if (editing) {
    return (
      <input
        autoFocus
        value={draft}
        placeholder="不填用邮箱前缀"
        onChange={(e) => setDraft((e.nativeEvent as InputEvent).isComposing ? e.target.value : clampLabel(e.target.value))}
        onCompositionEnd={(e) => setDraft(clampLabel(e.currentTarget.value))}
        onBlur={commit}
        onKeyDown={onKey}
        aria-label="标签名"
        className="w-32 rounded-md border border-line-strong bg-surface px-1.5 text-[13px] text-ink outline-none"
      />
    )
  }
  return (
    <button
      type="button"
      title="双击修改标签名（最多 8 个英文字符或 6 个汉字）"
      onDoubleClick={() => {
        setDraft(custom)
        setEditing(true)
      }}
      className="truncate text-left text-[13.5px] font-medium text-ink"
    >
      {PLATFORM_LABEL[a.platform]} · {displayLabel(a, all)}
    </button>
  )
}

export function AccountsPanel() {
  const accounts = useAccounts((s) => s.accounts)
  const [platform, setPlatform] = useState<Platform>('chatgpt')
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [hint, setHint] = useState<string>()
  const [error, setError] = useState<string>()
  const [shownId, setShownId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<AccountInfo | null>(null)
  const shown = accounts.find((a) => a.id === shownId) ?? null
  const api = lz()

  // 账号被删除 / 停用时收起原网页
  useEffect(() => {
    if (shownId && !accounts.some((a) => a.id === shownId && a.enabled)) setShownId(null)
  }, [accounts, shownId])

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

  const onAdd = () =>
    run('add', async () => {
      const a = await lzx().accounts.add(platform, label.trim() || undefined)
      setLabel('')
      await useAccounts.getState().load()
      setShownId(a.id)
      setHint(`已添加「${a.label || PLATFORM_LABEL[platform]}」：这是一个全新的独立登录环境，已在下方打开 ${PLATFORM_LABEL[platform]} 登录页，请在里面登录。`)
    })

  const ready = accounts.filter((a) => a.enabled && a.status === 'ready').length

  return (
    <div className="flex flex-col gap-5 animate-veil-in">
      <PanelHeader
        title="网页 AI 账号"
        desc="以内嵌方式常驻网页 AI 页面，每个账号独立登录态。"
        right={<StatusBadge status={ready > 0 ? 'online' : accounts.length ? 'attention' : 'offline'} label={ready > 0 ? `${ready} 个账号就绪` : accounts.length ? '暂无就绪账号' : '尚未添加'} className="h-6 px-2.5 text-[12.5px]" />}
      />
      {hint && <Notice tone="ok">{hint}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}

      <form
        onSubmit={(e) => {
          e.preventDefault()
          void onAdd()
        }}
        className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4 shadow-soft"
      >
        <h3 className="text-[13px] font-semibold text-ink">添加网页 AI</h3>
        <div className="grid grid-cols-[190px_1fr_auto] items-end gap-3">
          <Field label="平台">
            <Select<Platform>
              value={platform}
              onValueChange={setPlatform}
              options={PLATFORMS.map((p) => ({ value: p, label: PLATFORM_LABEL[p], description: host(p) }))}
              aria-label="平台"
            />
          </Field>
          <Field label="标签（可选）">
            <TextInput value={label} onChange={(e) => setLabel(e.target.value)} placeholder="例如：工作号 / Plus 账号" maxLength={80} />
          </Field>
          <Button type="submit" variant="primary" disabled={!api || busy !== null}>
            {busy === 'add' ? <Loader2 className="animate-spin" /> : <Plus />} 添加
          </Button>
        </div>
        <p className="text-[11.5px] leading-[17px] text-ink-muted">
          每次添加都是一个全新的独立登录环境（不会沿用已登录的账号），添加后会在下方自动打开该平台登录页，由你自己登录，应用不会代填账号密码。
          内嵌登录环境与 Chrome 等浏览器互不相通，读不到浏览器里的登录；没登录的账号不会接收消息。
        </p>
      </form>

      <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-soft">
        {accounts.length === 0 ? (
          <p className="px-4 py-6 text-center text-[13px] text-ink-muted">还没有网页 AI 账号</p>
        ) : (
          <ul className="divide-y divide-line">
            {accounts.map((a) => {
              const conn = accountConn(a)
              const isShown = shownId === a.id
              const needsLogin = a.enabled && a.status === 'needs_login'
              return (
                <li key={a.id} className={cn('flex items-center gap-3 px-4 py-3', isShown && 'bg-accent-50/50')}>
                  <BrandLogo brand={a.platform} px={30} />
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <LabelEditor a={a} />
                      <span className="shrink-0 font-mono text-[10.5px] text-ink-faint">
                        {a.platform}-{a.id.slice(0, 8)}
                      </span>
                    </div>
                    {a.identity ? (
                      <p className="flex items-center gap-1 truncate text-[12px] text-ink-secondary">
                        <UserRound className="size-3 shrink-0" aria-hidden />
                        <span className="truncate">{a.identity}</span>
                      </p>
                    ) : (
                      <p className="flex items-center gap-1 truncate text-[12px] text-ink-muted">
                        <Globe className="size-3 shrink-0" aria-hidden />
                        <span className="truncate">{host(a.platform)}</span>
                      </p>
                    )}
                    {(a.proxy || a.timezone || a.locale) && (
                      <p className="truncate font-mono text-[12px] text-ink-secondary" title="在「设置 → 代理 / 时区 / 语言」里修改">
                        {[a.proxy ? `代理 · ${a.proxy.replace(/\/\/[^@/]*@/, '//***@')}` : '直连', a.timezone ? `时区 ${a.timezone}` : '', a.locale ? `语言 ${a.locale}` : ''].filter(Boolean).join(' · ')}
                      </p>
                    )}
                  </div>
                  <StatusBadge status={conn} label={accountStatusText(a)} />
                  <SwitchPill
                    size="sm"
                    checked={a.enabled}
                    aria-label={`${a.enabled ? '停用' : '启用'} ${a.label}`}
                    onCheckedChange={(v) =>
                      void run(`enable:${a.id}`, async () => {
                        if (!v && isShown) setShownId(null)
                        await lzx().accounts.setEnabled(a.id, v)
                      })
                    }
                  />
                  <div className="flex shrink-0 items-center gap-1">
                    {needsLogin && !isShown ? (
                      <Button size="sm" variant="primary" onClick={() => setShownId(a.id)}>
                        <LogIn /> 登录
                      </Button>
                    ) : (
                      <Button size="sm" variant={isShown ? 'primary' : 'secondary'} disabled={!a.enabled} onClick={() => setShownId(isShown ? null : a.id)}>
                        {isShown ? <EyeOff /> : <Eye />} {isShown ? '隐藏' : '显示'}
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" disabled={!a.enabled || busy !== null} title="重载页面" aria-label="重载页面" onClick={() => void run(`reload:${a.id}`, () => lzx().accounts.reload(a.id))}>
                      <RotateCw className={cn(busy === `reload:${a.id}` && 'animate-spin')} />
                    </Button>
                    <Button size="sm" variant="danger" disabled={busy !== null} title="删除账号（同时清除登录数据）" aria-label="删除账号" onClick={() => setDeleting(a)}>
                      <Trash2 />
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {shown && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[12.5px] text-ink-secondary">
              正在显示「<span className="font-medium text-ink">{shown.label || PLATFORM_LABEL[shown.platform]}</span>」·{' '}
              {shown.status === 'needs_login' ? '未登录：在下面的页面里登录，登录后会自动就绪' : shown.identity ? `已登录 ${shown.identity}` : '登录后会自动就绪'}
            </p>
            <Button size="sm" variant="secondary" onClick={() => setShownId(null)}>
              <EyeOff /> 隐藏
            </Button>
          </div>
          <NativeView key={shown.id} accountId={shown.id} className="h-[600px] w-full" />
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        title={`删除「${deleting?.label || (deleting ? PLATFORM_LABEL[deleting.platform] : '')}」？`}
        description="会同时清除这个账号在荔枝Pro里的登录数据（cookie、缓存），之后需要重新添加并登录。网页 AI 平台上的账号本身不受影响。"
        confirmText="删除"
        danger
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          const a = deleting
          setDeleting(null)
          if (!a) return
          if (shownId === a.id) setShownId(null)
          void run(`remove:${a.id}`, async () => {
            await lzx().accounts.remove(a.id)
            await useAccounts.getState().load()
            setHint(`已删除「${a.label || PLATFORM_LABEL[a.platform]}」及其登录数据`)
          })
        }}
      />
    </div>
  )
}
