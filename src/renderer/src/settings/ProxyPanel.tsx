/**
 * 设置 → 代理池：每个网页 AI 账号绑定一个代理 URL（http / https / socks4 / socks5）。
 */
import { useEffect, useState } from 'react'
import { Loader2, Save, X } from 'lucide-react'
import { PLATFORM_LABEL, type AccountInfo } from '@shared/types'
import { lzx } from '@/lib/bridge'
import { errorText } from '@/lib/format'
import { accountWho } from '@/chat/logic'
import { useAccounts } from '@/store/stores'
import { BrandLogo } from '@/ui/BrandLogo'
import { Button } from '@/ui/Button'
import { TextInput } from '@/ui/Field'
import { Notice, PanelHeader } from './parts'

/** 校验代理 URL；空串表示不使用代理 */
export function validateProxy(raw: string): string | null {
  const v = raw.trim()
  if (!v) return null
  try {
    const u = new URL(v)
    if (!['http:', 'https:', 'socks:', 'socks4:', 'socks5:'].includes(u.protocol)) return '只支持 http / https / socks4 / socks5 代理'
    if (!u.hostname || !u.port) return '需要包含主机和端口，例如 socks5://127.0.0.1:7890'
    return null
  } catch {
    return '代理地址格式不正确，例如 http://127.0.0.1:7890'
  }
}

function ProxyRow({ a }: { a: AccountInfo }) {
  const [value, setValue] = useState(a.proxy ?? '')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  useEffect(() => setValue(a.proxy ?? ''), [a.proxy])
  const invalid = validateProxy(value)
  const dirty = value.trim() !== (a.proxy ?? '')
  const save = async (next: string | null) => {
    setBusy(true)
    setMsg(null)
    try {
      await lzx().accounts.setProxy(a.id, next)
      setMsg({ ok: true, text: next ? '已保存，页面将通过该代理重新加载' : '已改为直连' })
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <li className="flex flex-col gap-1.5 px-4 py-3">
      <div className="flex items-center gap-3">
        <BrandLogo brand={a.platform} px={28} />
        <div className="w-48 min-w-0 shrink-0">
          <p className="truncate text-[13px] font-medium text-ink">{PLATFORM_LABEL[a.platform]}</p>
          <p className="truncate text-[11.5px] text-ink-muted">{accountWho(a)}</p>
        </div>
        <TextInput
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="直连（不使用代理）"
          spellCheck={false}
          invalid={Boolean(invalid)}
          className="flex-1 font-mono text-[12.5px]"
          aria-label={`${accountWho(a)} 的代理`}
        />
        <Button size="sm" variant="primary" disabled={busy || !dirty || Boolean(invalid)} onClick={() => void save(value.trim() || null)}>
          {busy ? <Loader2 className="animate-spin" /> : <Save />} 保存
        </Button>
        {a.proxy && (
          <Button size="sm" variant="ghost" disabled={busy} title="清除代理" aria-label="清除代理" onClick={() => void save(null)}>
            <X />
          </Button>
        )}
      </div>
      {invalid && <p className="pl-[236px] text-[11.5px] text-status-error">{invalid}</p>}
      {msg && <p className={`pl-[236px] text-[11.5px] ${msg.ok ? 'text-status-online-ink' : 'text-status-error'}`}>{msg.text}</p>}
    </li>
  )
}

export function ProxyPanel() {
  const accounts = useAccounts((s) => s.accounts)
  return (
    <div className="flex flex-col gap-5 animate-veil-in">
      <PanelHeader title="代理池" desc="给每个网页 AI 账号单独绑定出口代理；留空为直连。修改后该账号页面会重新加载。" />
      <Notice tone="warn">同一个平台的多个账号建议使用不同出口，避免被识别为同一设备频繁切换账号。代理里的用户名密码只保存在本机。</Notice>
      <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-soft">
        {accounts.length === 0 ? (
          <p className="px-4 py-6 text-center text-[13px] text-ink-muted">还没有网页 AI 账号</p>
        ) : (
          <ul className="divide-y divide-line">
            {accounts.map((a) => (
              <ProxyRow key={a.id} a={a} />
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
