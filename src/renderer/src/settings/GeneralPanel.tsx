/**
 * 设置 → 常规与安全：皮肤、闭环最大轮数、危险命令、常驻页面上限、直接派单、开发控制端口。
 */
import { useEffect, useState } from 'react'
import { ShieldAlert } from 'lucide-react'
import { useSettings } from '@/store/stores'
import { Button } from '@/ui/Button'
import { NumberStepper } from '@/ui/Controls'
import { Field, TextInput } from '@/ui/Field'
import { Select } from '@/ui/Select'
import { Card, PanelHeader, SwitchRow } from './parts'

export function GeneralPanel() {
  const s = useSettings((st) => st.settings)
  const set = useSettings((st) => st.set)
  const [port, setPort] = useState(String(s.devPort || ''))
  useEffect(() => setPort(String(s.devPort || '')), [s.devPort])
  const portNum = Number(port)
  const portValid = port === '' || (Number.isInteger(portNum) && portNum >= 1024 && portNum <= 65535)

  return (
    <div className="flex flex-col gap-5 animate-veil-in">
      <PanelHeader title="常规与安全" desc="闭环与执行安全策略、账号常驻与开发端口" />

      <Card title={<span className="inline-flex items-center gap-1.5"><ShieldAlert className="size-4 text-ink-secondary" /> 闭环与执行</span>}>
        <div className="grid grid-cols-2 gap-4">
          <Field label="闭环最大轮数" hint="网页 AI ↔ 执行 Agent 来回的上限，到达后停止并请你确认">
            <NumberStepper value={s.maxRounds} onChange={(v) => void set({ maxRounds: v })} min={1} max={200} presets={[10, 30, 60]} aria-label="闭环最大轮数" />
          </Field>
          <Field label="危险命令" hint="执行 Agent 请求运行危险命令（删除、联网下载等）时">
            <Select<'ask' | 'allow_once'>
              value={s.dangerousCommand}
              onValueChange={(v) => void set({ dangerousCommand: v })}
              options={[
                { value: 'ask', label: '每次询问', description: '在任务中心弹出允许 / 拒绝' },
                { value: 'allow_once', label: '自动允许一次', description: '不打断，逐条记录到任务日志' }
              ]}
              aria-label="危险命令"
            />
          </Field>
        </div>
        <SwitchRow
          label="跳过网页 AI，直接派单"
          hint="选中具体执行 Agent 时，把输入直接作为任务派给它（也可在输入框的「执行 Agent」菜单里切换）"
          checked={s.directDispatch}
          onChange={(v) => void set({ directDispatch: v })}
        />
      </Card>

      <Card title="资源">
        <Field
          label="暖账号上限"
          hint="热 = 正在显示或回复；暖 = 网页活着但已节流、从窗口摘下，可立即回复；冷 = 没有网页，只留登录数据，首条消息要先打开网页（约 3–8 秒）。暖账号闲置 10 分钟转冷；同平台同出口（代理相同）只暖 1 个；内存紧张时自动降到 2 个 / 0 个。热账号不受限制"
        >
          <NumberStepper value={s.warmLimit ?? 4} onChange={(v) => void set({ warmLimit: v })} min={0} max={16} presets={[2, 4, 8]} aria-label="暖账号上限" />
        </Field>
        <Field label="常驻页面上限" hint="0 = 不限（默认）。填数字则另外限制同时有网页的账号数（热 + 暖）；正在显示或回复的账号即使超出也不会被关闭">
          <NumberStepper value={s.maxResident} onChange={(v) => void set({ maxResident: v })} min={0} max={24} presets={[0, 4, 8]} aria-label="常驻页面上限（0 = 不限）" />
        </Field>
        <SwitchRow
          label="定期检查休眠账号的登录状态"
          hint="每 30 分钟轮流短暂唤醒 1 个休眠账号，检查登录态后立即回到休眠。每次都是一次无人值守的整页加载，为防风控默认关闭；高风险平台与有风控记录的账号不参与"
          checked={s.coldCheck === true}
          onChange={(v) => void set({ coldCheck: v })}
        />
      </Card>

      <Card title="开发">
        <Field
          label="开发控制端口"
          hint="默认关闭。仅监听 127.0.0.1、无鉴权，能读取消息并在账号页面里执行脚本，只在开发时开启（建议 17322）；留空 = 关闭"
          error={portValid ? undefined : '端口需在 1024–65535 之间'}
        >
          <div className="flex gap-2">
            <TextInput value={port} onChange={(e) => setPort(e.target.value.replace(/[^\d]/g, ''))} placeholder="关闭" inputMode="numeric" className="w-40 font-mono text-[12.5px]" invalid={!portValid} />
            <Button size="md" variant="secondary" disabled={!portValid || (portNum || 0) === s.devPort} onClick={() => void set({ devPort: port === '' ? 0 : portNum })}>
              应用
            </Button>
            {s.devPort > 0 && (
              <Button size="md" variant="ghost" onClick={() => void set({ devPort: 0 })}>
                关闭
              </Button>
            )}
          </div>
        </Field>
        <SwitchRow
          label="允许开发端口操作网页 AI 账号"
          hint="默认关闭（防风控）。打开后开发端口的 /send、/eval、原网页截图可作用于账号页，但仍受全部风控规则约束：有风控记录或退出自动使用的账号拒绝、国内平台敏感内容拦截、长度上限与发送节奏都不能绕过。测试完请关掉"
          checked={s.devAccountAccess === true}
          onChange={(v) => void set({ devAccountAccess: v })}
        />
      </Card>
    </div>
  )
}
