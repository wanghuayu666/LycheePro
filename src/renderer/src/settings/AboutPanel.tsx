/**
 * 设置 → 关于荔枝Pro：版本、开源声明（BotArk 界面外观、LobeHub Icons，均为 MIT）、商标声明、开发菜单。
 */
import { useEffect, useState } from 'react'
import { ExternalLink, LayoutGrid } from 'lucide-react'
import { lz } from '@/lib/bridge'
import { useUi } from '@/store/stores'
import { BrandLogo } from '@/ui/BrandLogo'
import { Button } from '@/ui/Button'
import { Card, PanelHeader } from './parts'

const mit = (holder: string) => `MIT License

Copyright (c) ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-3">
      <span className="text-[13px] text-ink-secondary">{label}</span>
      <span className="min-w-0 truncate text-right font-mono text-[12px] text-ink">{value}</span>
    </div>
  )
}

function Link({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <button type="button" onClick={() => void lz()?.app.openExternal(href)} className="inline-flex items-center gap-0.5 text-accent-700 underline-offset-2 hover:underline">
      {children} <ExternalLink className="size-3" aria-hidden />
    </button>
  )
}

export function AboutPanel() {
  const [version, setVersion] = useState('')
  useEffect(() => {
    void lz()
      ?.app.version()
      .then(setVersion, () => undefined)
  }, [])

  return (
    <div className="flex flex-col gap-5 animate-veil-in">
      <div className="flex items-center gap-3">
        <BrandLogo brand="app" px={48} />
        <PanelHeader title="荔枝Pro" desc="多网页 AI 账号聚合 + 本地 Agent 执行；回复经消息显示引擎统一显示" />
      </div>

      <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface shadow-soft">
        <Row label="版本" value={version || '—'} />
        <Row label="界面语言" value="简体中文" />
        <Row label="运行环境" value={window.lizhiHost ? `桌面端 · ${window.lizhiHost.platform}` : '浏览器预览'} />
      </div>

      <Card title="开源声明">
        <p className="text-[12.5px] leading-5 text-ink-secondary">
          界面外观参考并移植自开源项目 <span className="font-medium text-ink">BotArk</span>（作者 qybaihe，<Link href="https://github.com/qybaihe/botark">github.com/qybaihe/botark</Link>
          ），按 MIT 许可证使用并保留原版权声明。
        </p>
        <p className="text-[12.5px] leading-5 text-ink-secondary">
          网页 AI 与执行 Agent 的图标来自 <span className="font-medium text-ink">LobeHub Icons</span>（@lobehub/icons-static-svg，<Link href="https://github.com/lobehub/lobe-icons">github.com/lobehub/lobe-icons</Link>），MIT 许可证。
        </p>
        <details className="group rounded-xl bg-sunken/50 px-3 py-2">
          <summary className="cursor-default text-[12px] font-medium text-ink-secondary select-none">许可证全文</summary>
          <pre className="mt-2 max-h-64 overflow-auto font-mono text-[10.5px] leading-[15px] whitespace-pre-wrap text-ink-secondary">
            {'BotArk\n\n' + mit('2026 BotHub contributors') + '\n\n────────\n\nLobeHub Icons\n\n' + mit('2023 LobeHub')}
          </pre>
        </details>
      </Card>

      <Card title="商标声明">
        <p className="text-[12.5px] leading-5 text-ink-secondary">
          OpenAI / ChatGPT、Anthropic / Claude、Google / Gemini、xAI / Grok、DeepSeek、Nous Research / Hermes Agent 等名称与 logo 均为其各自所有者的商标，此处仅用于标识对应服务，
          不代表任何合作或背书。荔枝Pro通过你自己登录的网页账号工作，请遵守各平台的使用条款。
        </p>
      </Card>

      <Card title="开发">
        <div className="flex items-center justify-between gap-3">
          <p className="text-[12.5px] text-ink-secondary">查看全部消息块（markdown、代码、图表、artifact、快照…）在两种皮肤下的渲染效果。</p>
          <Button size="sm" variant="secondary" onClick={() => useUi.getState().openGallery()}>
            <LayoutGrid /> 消息块画廊
          </Button>
        </div>
      </Card>
    </div>
  )
}
