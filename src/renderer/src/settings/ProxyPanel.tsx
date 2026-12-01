/**
 * 设置 → 代理 / 时区 / 语言：每个网页 AI 账号单独绑定出口代理（http / https / socks5），以及与出口一致的时区、语言（FIXPLAN #38）。
 * 留空 = 系统值（直连 / 本机时区 / 本机语言）。配了代理时 WebRTC 只走代理，不会经 STUN 暴露真实 IP；直连时与真 Chrome 一致（mDNS 匿名化本机地址）。
 * 「按出口填写」经该账号的代理请求公开的 IP 归属接口，自动填入出口所在地的时区与常用语言（不经过账号网页、不带账号登录信息）。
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
import { Notice, PanelHeader } from './parts'
import { DetectExitButton, NetFields } from './NetFields'
import { netError, netPayload, validateProxy, type NetValue } from './netIdentityForm'

export { validateLocale, validateProxy, validateTimezone } from './netIdentityForm'

function fromAccount(a: AccountInfo): NetValue {
  return { proxy: a.proxy ?? '', timezone: a.timezone ?? '', locale: a.locale ?? '' }
}

function ProxyRow({ a }: { a: AccountInfo }) {
  const [net, setNet] = useState<NetValue>(() => fromAccount(a))
  const [busy, setBusy] = useState<null | 'save' | 'detect'>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  useEffect(() => setNet(fromAccount(a)), [a.proxy, a.timezone, a.locale])
  const bad = netError(net)
  const next = netPayload(net)
  const dirty = (next.proxy ?? '') !== (a.proxy ?? '') || (next.timezone ?? '') !== (a.timezone ?? '') || (next.locale ?? '') !== (a.locale ?? '')
  const save = async (n: { proxy: string | null; timezone: string | null; locale: string | null }) => {
    setBusy('save')
    setMsg(null)
    try {
      await lzx().accounts.setProxy(a.id, n.proxy, { timezone: n.timezone, locale: n.locale })
      const parts = [n.proxy ? '代理已保存' : '已改为直连', n.timezone ? `时区 ${n.timezone}` : '时区跟随系统', n.locale ? `语言 ${n.locale}` : '语言跟随系统']
      setMsg({ ok: true, text: `${parts.join(' · ')}；页面将重新加载` })
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) })
    } finally {
      setBusy(null)
    }
  }
  const detect = async () => {
    setBusy('detect')
    setMsg(null)
    try {
      const g = await lzx().accounts.detectExit(a.id, net.proxy.trim() || null)
      setNet((v) => ({ ...v, timezone: g.timezone, locale: g.locale }))
      setMsg({ ok: true, text: `出口在 ${g.country}${g.city ? ` · ${g.city}` : ''}：已填入时区 ${g.timezone}、语言 ${g.locale}，点「保存」生效` })
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) })
    } finally {
      setBusy(null)
    }
  }
  const hasAny = Boolean(a.proxy || a.timezone || a.locale)
  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <div className="flex items-center gap-3">
        <BrandLogo brand={a.platform} px={28} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium text-ink">{PLATFORM_LABEL[a.platform]}</p>
          <p className="truncate text-[12px] text-ink-secondary">{accountWho(a)}</p>
        </div>
        <DetectExitButton busy={busy === 'detect'} disabled={busy !== null || Boolean(validateProxy(net.proxy))} title="经这个账号的代理检测出口所在地，自动填入时区与语言" onClick={() => void detect()} />
        <Button size="sm" variant="primary" disabled={busy !== null || !dirty || Boolean(bad)} onClick={() => void save(next)}>
          {busy === 'save' ? <Loader2 className="animate-spin" /> : <Save />} 保存
        </Button>
        {hasAny && (
          <Button size="sm" variant="ghost" disabled={busy !== null} title="清除代理、时区与语言（全部跟随系统）" aria-label="清除代理、时区与语言" onClick={() => void save({ proxy: null, timezone: null, locale: null })}>
            <X />
          </Button>
        )}
      </div>
      <NetFields value={net} onChange={setNet} layout="row" who={accountWho(a)} proxyPlaceholder="直连（不使用代理）" />
      {msg && <p className={`text-[12px] ${msg.ok ? 'text-status-online-ink' : 'text-status-error-ink'}`}>{msg.text}</p>}
    </li>
  )
}

export function ProxyPanel() {
  const accounts = useAccounts((s) => s.accounts)
  return (
    <div className="flex flex-col gap-5 animate-veil-in">
      <PanelHeader title="代理 / 时区 / 语言" desc="给每个网页 AI 账号单独绑定出口代理，以及与出口一致的时区、语言；留空跟随系统。修改后该账号页面会重新加载。" />
      <Notice tone="warn">
        同一个平台的多个账号建议使用不同出口，避免被识别为同一设备频繁切换账号。配了代理时，时区与语言最好与出口所在地一致（可点「按出口填写」）；配了代理的账号网页 WebRTC 只走代理，不会经它暴露本机真实 IP；直连账号与真 Chrome 一样，本机内网地址以匿名名称出现。代理里的用户名密码只保存在本机。
      </Notice>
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
