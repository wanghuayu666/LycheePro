/**
 * 账号网络身份表单（代理 / 时区 / 语言 + 校验提示），设置页「代理 / 时区 / 语言」与添加账号弹窗共用。
 *   - layout="row"：三栏一行（设置页）；layout="stack"：代理一整行，时区 / 语言并排（窄弹窗）
 *   - 「按出口填写」按钮单独导出（DetectExitButton），放在哪里由使用方决定
 */
import { useId, useMemo } from 'react'
import { Loader2, LocateFixed } from 'lucide-react'
import { cn } from '@/lib/cn'
import { Button } from '@/ui/Button'
import { TextInput } from '@/ui/Field'
import { COMMON_LOCALE, COMMON_TZ, PROXY_EXAMPLE, netError, validateLocale, validateProxy, validateTimezone, type NetValue } from './netIdentityForm'

export function useSystemNet(): { tz: string; locale: string } {
  return useMemo(() => ({ tz: Intl.DateTimeFormat().resolvedOptions().timeZone || '本机', locale: navigator.language || '本机' }), [])
}

export function NetFields({
  value,
  onChange,
  layout = 'row',
  who,
  proxyPlaceholder = `留空直连，例如 ${PROXY_EXAMPLE}`,
  disabled
}: {
  value: NetValue
  onChange: (next: NetValue) => void
  layout?: 'row' | 'stack'
  /** 无障碍标签前缀（如账号名） */
  who?: string
  proxyPlaceholder?: string
  disabled?: boolean
}) {
  const sys = useSystemNet()
  const uid = useId()
  const tzList = `${uid}-tz`
  const locList = `${uid}-loc`
  const bad = netError(value)
  const pre = who ? `${who} 的` : ''
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <datalist id={tzList}>
        {COMMON_TZ.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
      <datalist id={locList}>
        {COMMON_LOCALE.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
      <div className={cn('grid gap-2', layout === 'row' ? 'grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1fr)]' : 'grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]')}>
        <label className={cn('flex min-w-0 flex-col gap-1', layout === 'stack' && 'col-span-2')}>
          <span className="text-[12px] text-ink-secondary">代理地址</span>
          <TextInput
            value={value.proxy}
            onChange={(e) => onChange({ ...value, proxy: e.target.value })}
            placeholder={proxyPlaceholder}
            title={value.proxy ? undefined : proxyPlaceholder}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            disabled={disabled}
            invalid={Boolean(validateProxy(value.proxy))}
            className="font-mono text-[12.5px]"
            aria-label={`${pre}代理地址`}
          />
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-[12px] text-ink-secondary">时区</span>
          <TextInput
            value={value.timezone}
            onChange={(e) => onChange({ ...value, timezone: e.target.value })}
            placeholder={`系统（${sys.tz}）`}
            title={value.timezone ? undefined : `留空 = 系统时区（${sys.tz}）`}
            spellCheck={false}
            autoComplete="off"
            disabled={disabled}
            list={tzList}
            invalid={Boolean(validateTimezone(value.timezone))}
            className="font-mono text-[12.5px]"
            aria-label={`${pre}时区`}
          />
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-[12px] text-ink-secondary">语言</span>
          <TextInput
            value={value.locale}
            onChange={(e) => onChange({ ...value, locale: e.target.value })}
            placeholder={`系统（${sys.locale}）`}
            title={value.locale ? undefined : `留空 = 系统语言（${sys.locale}）`}
            spellCheck={false}
            autoComplete="off"
            disabled={disabled}
            list={locList}
            invalid={Boolean(validateLocale(value.locale))}
            className="font-mono text-[12.5px]"
            aria-label={`${pre}语言`}
          />
        </label>
      </div>
      {bad && <p className="text-[12px] text-status-error-ink">{bad}</p>}
    </div>
  )
}

/** 「按出口填写」：经代理（或直连）检测出口所在地，填入时区与语言 */
export function DetectExitButton({ busy, disabled, onClick, title }: { busy: boolean; disabled?: boolean; onClick: () => void; title?: string }) {
  return (
    <Button size="sm" variant="secondary" disabled={busy || disabled} title={title ?? '经这个代理检测出口所在地，自动填入时区与语言（不经过账号网页、不带登录信息）'} onClick={onClick}>
      {busy ? <Loader2 className="animate-spin" /> : <LocateFixed />} 按出口填写
    </Button>
  )
}
