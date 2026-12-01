/**
 * 设置与账号：左侧二级导航（执行 Agent / 网页 AI 账号 / 代理池 / 常规与安全 / 关于荔枝Pro）+ 右侧内容。
 */
import { ArrowLeft, Bot, Globe, Info, Server, Settings, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/cn'
import { useAccounts, useAgents, useUi, type SettingsTab } from '@/store/stores'
import { AboutPanel } from './AboutPanel'
import { AccountsPanel } from './AccountsPanel'
import { AgentsPanel } from './AgentsPanel'
import { GeneralPanel } from './GeneralPanel'
import { ProxyPanel } from './ProxyPanel'

interface NavItem {
  id: SettingsTab
  label: string
  icon: LucideIcon
  count?: number
}

export function SettingsView() {
  const tab = useUi((s) => s.settingsTab)
  const agentCount = useAgents((s) => s.agents.length)
  const accountCount = useAccounts((s) => s.accounts.length)
  const nav: NavItem[] = [
    { id: 'agents', label: '执行 Agent', icon: Bot, count: agentCount },
    { id: 'accounts', label: '网页 AI 账号', icon: Globe, count: accountCount },
    { id: 'proxy', label: '代理 / 时区 / 语言', icon: Server },
    { id: 'general', label: '常规与安全', icon: Settings },
    { id: 'about', label: '关于荔枝Pro', icon: Info }
  ]

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-main">
      <header className="drag-region flex h-[52px] shrink-0 items-center gap-3 px-4">
        <button
          type="button"
          onClick={() => useUi.getState().closeSettings()}
          className="no-drag press inline-flex h-8 items-center gap-1.5 rounded-full border border-line bg-main px-3 text-[13px] text-ink shadow-soft hover:bg-hover"
        >
          <ArrowLeft className="size-3.5" /> 返回
        </button>
        <h1 className="text-[14px] font-semibold text-ink">设置</h1>
      </header>
      <div className="flex min-h-0 flex-1">
        <nav className="w-[220px] shrink-0 border-r border-line px-2.5 pt-2" aria-label="设置分区">
          <ul className="flex flex-col gap-0.5">
            {nav.map((n) => {
              const active = n.id === tab
              return (
                <li key={n.id}>
                  <button
                    type="button"
                    onClick={() => useUi.getState().openSettings(n.id)}
                    aria-current={active}
                    className={cn('press flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13.5px] transition-colors', active ? 'bg-active font-medium text-ink' : 'text-ink-secondary hover:bg-hover hover:text-ink')}
                  >
                    <n.icon className="size-4 shrink-0" />
                    <span className="flex-1 truncate">{n.label}</span>
                    {n.count !== undefined && n.count > 0 && <span className="grid h-5 min-w-5 place-items-center rounded-full bg-hover px-1 text-[11px] text-ink-muted tabular-nums">{n.count}</span>}
                  </button>
                </li>
              )
            })}
          </ul>
        </nav>
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[900px] px-10 py-8">
            {tab === 'agents' && <AgentsPanel />}
            {tab === 'accounts' && <AccountsPanel />}
            {tab === 'proxy' && <ProxyPanel />}
            {tab === 'general' && <GeneralPanel />}
            {tab === 'about' && <AboutPanel />}
          </div>
        </div>
      </div>
    </section>
  )
}
