/** 画廊页示例数据：覆盖所有 LzBlock kind（数据均为示例，不代表真实行情） */
import type { LzAsset, LzBlock } from '@shared/types'

/** 生成一张渐变 SVG 小图（data: URL） */
export function demoImage(label: string, hue: number, w = 512, h = 512): LzAsset {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},80%,62%)"/><stop offset="1" stop-color="hsl(${(hue + 60) % 360},75%,45%)"/></linearGradient></defs>
<rect width="100%" height="100%" fill="url(#g)"/><circle cx="${w * 0.72}" cy="${h * 0.3}" r="${Math.min(w, h) * 0.14}" fill="rgba(255,255,255,.35)"/>
<path d="M0 ${h * 0.78} Q ${w * 0.3} ${h * 0.55} ${w * 0.55} ${h * 0.75} T ${w} ${h * 0.7} V ${h} H 0 Z" fill="rgba(0,0,0,.18)"/>
<text x="50%" y="54%" text-anchor="middle" font-family="-apple-system,PingFang SC,sans-serif" font-size="${Math.min(w, h) * 0.09}" fill="#fff" font-weight="600">${label}</text></svg>`
  return { url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, mime: 'image/svg+xml', width: w, height: h, name: `${label}.svg`, state: 'ready' }
}

const MARKDOWN = `## 牛顿-莱布尼茨公式与正态分布

微积分基本定理把**积分**与**导数**联系在一起：若 \\(F'(x) = f(x)\\)，则

\\[
\\int_a^b f(x)\\,dx = F(b) - F(a)
\\]

正态分布的概率密度函数为 $f(x)=\\frac{1}{\\sigma\\sqrt{2\\pi}}e^{-\\frac{(x-\\mu)^2}{2\\sigma^2}}$，其中：

- $\\mu$：均值，决定曲线的中心位置
- $\\sigma$：标准差，决定曲线的「胖瘦」
- [x] 已推导期望 $E[X]=\\mu$
- [ ] 待推导方差 $\\operatorname{Var}(X)=\\sigma^2$

$$
\\begin{aligned}
\\nabla \\cdot \\mathbf{E} &= \\frac{\\rho}{\\varepsilon_0} \\\\
\\nabla \\times \\mathbf{B} &= \\mu_0\\mathbf{J} + \\mu_0\\varepsilon_0\\frac{\\partial \\mathbf{E}}{\\partial t}
\\end{aligned}
$$

### 主要宽基指数对比（示例数据）

| 指数 | 代码 | 收盘点位 | 涨跌幅 | 成交额（亿元） |
| :--- | :---: | ---: | ---: | ---: |
| 上证指数 | 000001 | 3,412.56 | +0.82% | 4,215 |
| 深证成指 | 399001 | 10,985.12 | +1.15% | 5,630 |
| 创业板指 | 399006 | 2,268.40 | +1.73% | 2,104 |
| 沪深300 | 000300 | 3,987.33 | +0.94% | 3,350 |
| 中证1000 | 000852 | 6,120.87 | -0.21% | 2,876 |

> 注：以上为演示数据，不构成投资建议。根据公开报道[1]，近期成交额维持在万亿以上[2]，北向资金持续流入[3]。

脚注示例：KaTeX 支持绝大多数 LaTeX 数学命令[^katex]。

\`\`\`python
import numpy as np

def softmax(x: np.ndarray) -> np.ndarray:
    """数值稳定的 softmax"""
    z = x - x.max(axis=-1, keepdims=True)
    e = np.exp(z)
    return e / e.sum(axis=-1, keepdims=True)

print(softmax(np.array([1.0, 2.0, 3.0])))
\`\`\`

\`\`\`html
<div style="font:600 28px/1.4 -apple-system;text-align:center;padding:24px;background:linear-gradient(90deg,#f43f5e,#f59e0b);-webkit-background-clip:text;color:transparent">
  点击上方「运行预览」看效果 🍒
</div>
\`\`\`

\`\`\`mermaid
sequenceDiagram
  participant U as 用户
  participant L as 荔枝Pro
  participant W as 网页 AI
  U->>L: 发送问题
  L->>W: 原生输入框填字并发送
  W-->>L: SSE 流（逐帧解析为 LzDelta）
  L-->>U: 按块渲染（≤50ms 一批）
\`\`\`

![示例图片](${demoImage('Markdown 图片', 200, 640, 360).url})

[^katex]: 参见 KaTeX 官方文档的支持函数列表。
`

const PARTICLES_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:#0b0b12;overflow:hidden}
canvas{display:block;width:100%;height:100%}
.tip{position:fixed;left:12px;bottom:10px;color:#a1a1aa;font:12px -apple-system,PingFang SC,sans-serif}
</style></head><body><canvas id="c"></canvas><div class="tip">移动鼠标吸引粒子 · 点击爆发</div>
<script>
const c=document.getElementById('c'),x=c.getContext('2d');let W,H,ps=[],m={x:-999,y:-999};
function rs(){W=c.width=innerWidth*devicePixelRatio;H=c.height=innerHeight*devicePixelRatio}addEventListener('resize',rs);rs();
for(let i=0;i<260;i++)ps.push({x:Math.random()*W,y:Math.random()*H,vx:(Math.random()-.5)*2,vy:(Math.random()-.5)*2,h:Math.random()*360});
addEventListener('mousemove',e=>{m.x=e.clientX*devicePixelRatio;m.y=e.clientY*devicePixelRatio});
addEventListener('click',()=>ps.forEach(p=>{const a=Math.atan2(p.y-m.y,p.x-m.x);p.vx+=Math.cos(a)*12;p.vy+=Math.sin(a)*12}));
(function f(){x.fillStyle='rgba(11,11,18,.18)';x.fillRect(0,0,W,H);
for(const p of ps){const dx=m.x-p.x,dy=m.y-p.y,d=Math.hypot(dx,dy)+1;if(d<260*devicePixelRatio){p.vx+=dx/d*.35;p.vy+=dy/d*.35}
p.vx*=.97;p.vy*=.97;p.x+=p.vx;p.y+=p.vy;if(p.x<0||p.x>W)p.vx*=-1;if(p.y<0||p.y>H)p.vy*=-1;p.h=(p.h+.6)%360;
x.beginPath();x.fillStyle='hsl('+p.h+',90%,62%)';x.arc(p.x,p.y,2.2*devicePixelRatio,0,7);x.fill()}
requestAnimationFrame(f)})();
</script></body></html>`

const REACT_COUNTER = `import React, { useState, useEffect } from 'react'

export default function Counter() {
  const [count, setCount] = useState(0)
  const [auto, setAuto] = useState(false)

  useEffect(() => {
    if (!auto) return
    const t = setInterval(() => setCount((c) => c + 1), 500)
    return () => clearInterval(t)
  }, [auto])

  const color = count % 2 === 0 ? '#e11d48' : '#2563eb'
  return (
    <div style={{ fontFamily: '-apple-system, PingFang SC, sans-serif', textAlign: 'center', padding: 24 }}>
      <h2 style={{ margin: '0 0 8px' }}>React 计数器</h2>
      <p style={{ color: '#71717a', margin: '0 0 16px' }}>运行在沙箱 iframe 中（离线 React 19 运行时）</p>
      <div style={{ fontSize: 56, fontWeight: 700, color, transition: 'color .3s' }}>{count}</div>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'center', marginTop: 16 }}>
        <button onClick={() => setCount(count - 1)}>− 减一</button>
        <button onClick={() => setCount(0)}>重置</button>
        <button onClick={() => setCount(count + 1)}>＋ 加一</button>
        <button onClick={() => setAuto(!auto)}>{auto ? '⏸ 暂停' : '▶ 自动'}</button>
      </div>
      {count >= 10 && <p>🎉 已经数到 {count} 了！</p>}
    </div>
  )
}
`

const STOCK_CHART = {
  title: { text: 'A股行业板块涨跌幅（示例数据）', left: 'center', textStyle: { fontSize: 14 } },
  tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
  grid: { left: 40, right: 20, top: 50, bottom: 60, containLabel: true },
  xAxis: { type: 'category', data: ['半导体', '新能源车', '白酒', '银行', '医药', '军工', '光伏', '证券', '地产', '传媒'], axisLabel: { rotate: 30 } },
  yAxis: { type: 'value', axisLabel: { formatter: '{value}%' } },
  series: [
    {
      name: '涨跌幅',
      type: 'bar',
      data: [3.42, 2.18, -0.85, 0.36, 1.27, 2.95, -1.64, 4.12, -2.31, 1.58].map((v) => ({
        value: v,
        // A股习惯：红涨绿跌
        itemStyle: { color: v >= 0 ? '#e11d48' : '#16a34a', borderRadius: v >= 0 ? [4, 4, 0, 0] : [0, 0, 4, 4] }
      })),
      label: { show: true, position: 'top', formatter: '{c}%', fontSize: 11 }
    }
  ]
}

const VEGA = {
  $schema: 'https://vega.github.io/schema/vega-lite/v5.json',
  title: '月度访问量（Vega-Lite → ECharts 转换）',
  data: {
    values: [
      { month: '1月', site: '官网', pv: 120 }, { month: '2月', site: '官网', pv: 150 }, { month: '3月', site: '官网', pv: 210 },
      { month: '1月', site: '小程序', pv: 80 }, { month: '2月', site: '小程序', pv: 130 }, { month: '3月', site: '小程序', pv: 190 }
    ]
  },
  mark: 'line',
  encoding: { x: { field: 'month', type: 'ordinal' }, y: { field: 'pv', type: 'quantitative', title: '访问量（万）' }, color: { field: 'site', type: 'nominal' } }
}

const MERMAID_ARCH = `flowchart LR
  subgraph 渲染进程
    UI[对话视图] --> MB[MessageBlocks]
    MB --> MD[Markdown/KaTeX]
    MB --> AR[Artifact 沙箱]
    MB --> CH[ECharts]
  end
  subgraph 主进程
    CS[ChatService] --> CH2[CaptureHub]
    CH2 --> AS[(资源缓存)]
  end
  subgraph 账号页面
    INJ[注入脚本<br/>hook fetch/SSE] --> CH2
  end
  CH2 -- chat:stream --> UI`

const CITES = [
  { index: 1, title: '两市成交额连续多日突破万亿元', url: 'https://www.example.com/news/turnover', source: '示例财经', snippet: '沪深两市成交额连续多个交易日维持在万亿元以上……' },
  { index: 2, title: '市场流动性观察：成交活跃度回升', url: 'https://finance.example.org/liquidity', source: '示例证券报', snippet: '数据显示，近期市场交投活跃。' },
  { index: 3, title: '北向资金本周净流入统计', url: 'https://data.example.net/northbound', source: '示例数据', snippet: '本周北向资金累计净买入……' },
  { index: 4, title: 'KaTeX – The fastest math typesetting library', url: 'https://katex.org/', source: 'katex.org' }
]

export const GALLERY_BLOCKS: LzBlock[] = [
  {
    kind: 'thinking',
    id: 'g-think',
    seconds: 12,
    text: '用户想看荔枝Pro能还原哪些内容。我需要依次展示：**公式**、表格、代码、图表、架构图、交互产物……\n\n先确认 KaTeX 的写法兼容：`\\(..\\)`、`\\[..\\]`、`$..$`、`$$..$$` 都要支持。\n\n然后是 A 股柱状图——注意红涨绿跌。'
  },
  { kind: 'search', id: 'g-search', query: 'A股 成交额 北向资金 本周', results: CITES },
  { kind: 'markdown', id: 'g-md', text: MARKDOWN, fidelity: 'structured' },
  { kind: 'chart', id: 'g-chart', engine: 'echarts', spec: STOCK_CHART, title: 'A股行业板块涨跌幅（示例）' },
  { kind: 'chart', id: 'g-vega', engine: 'vega-lite', spec: VEGA },
  { kind: 'diagram', id: 'g-mermaid', engine: 'mermaid', source: MERMAID_ARCH, title: '荔枝Pro对话层架构' },
  {
    kind: 'diagram',
    id: 'g-svg',
    engine: 'svg',
    title: 'SVG 示意图（已净化）',
    source: `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="120" viewBox="0 0 360 120" onload="alert(1)"><script>alert(2)</script>
<rect x="10" y="30" width="100" height="60" rx="12" fill="#fde2e7" stroke="#e11d48"/><text x="60" y="65" text-anchor="middle" font-size="14" fill="#9f1239">网页 AI</text>
<path d="M115 60 H 240" stroke="#71717a" stroke-width="2" marker-end="url(#a)"/><defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M0 0 L10 5 L0 10z" fill="#71717a"/></marker></defs>
<rect x="245" y="30" width="100" height="60" rx="12" fill="#dbeafe" stroke="#2563eb"/><text x="295" y="65" text-anchor="middle" font-size="14" fill="#1e40af">荔枝Pro</text></svg>`
  },
  { kind: 'artifact', id: 'g-particles', type: 'html', title: '粒子特效演示', source: PARTICLES_HTML },
  { kind: 'artifact', id: 'g-react', type: 'react', title: 'React 计数器', source: REACT_COUNTER, lang: 'jsx' },
  {
    kind: 'code',
    id: 'g-code',
    lang: 'typescript',
    filename: 'throttle.ts',
    code: `/** 节流：≤50ms 一批上报 */\nexport function batch<T>(flush: (xs: T[]) => void, ms = 50) {\n  let buf: T[] = []\n  let timer: ReturnType<typeof setTimeout> | null = null\n  return (x: T) => {\n    buf.push(x)\n    if (timer) return\n    timer = setTimeout(() => {\n      flush(buf)\n      buf = []\n      timer = null\n    }, ms)\n  }\n}\n`
  },
  { kind: 'image', id: 'g-img', asset: demoImage('单张生成图', 330, 768, 512), alt: '示例生成图', prompt: '提示词：一颗晶莹的荔枝Pro，微距摄影，柔和逆光' },
  { kind: 'gallery', id: 'g-gallery2', images: [demoImage('图 1', 10), demoImage('图 2', 120)], alt: '两张' },
  { kind: 'gallery', id: 'g-gallery3', images: [demoImage('图 A', 200), demoImage('图 B', 260), demoImage('图 C', 300)], alt: '三张' },
  { kind: 'gallery', id: 'g-gallery4', images: [demoImage('1', 0), demoImage('2', 90), demoImage('3', 180), demoImage('4', 270)], alt: '四张' },
  {
    kind: 'gallery',
    id: 'g-gallery-state',
    images: [{ url: '', mime: 'image/png', state: 'pending', width: 512, height: 512 }, { url: 'lizhi-asset://missing.png', mime: 'image/png', state: 'error' }],
    alt: '加载中 / 失败'
  },
  {
    kind: 'tool',
    id: 'g-tool',
    name: 'python',
    status: 'done',
    input: 'import matplotlib.pyplot as plt\nplt.plot([1, 3, 2, 4])\nplt.savefig("out.png")',
    output: '[已保存] out.png',
    assets: [demoImage('out.png', 160, 400, 300)]
  },
  { kind: 'tool', id: 'g-tool2', name: 'web.search', status: 'running', input: '{"q":"荔枝Pro Electron"}' },
  {
    kind: 'file',
    id: 'g-file',
    asset: { url: 'lizhi-asset://demo.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name: '季度财报汇总.xlsx', bytes: 248_312, state: 'ready' }
  },
  { kind: 'audio', id: 'g-audio', asset: { url: 'lizhi-asset://demo.mp3', mime: 'audio/mpeg', name: '语音朗读.mp3', bytes: 1_048_576, state: 'ready' } },
  { kind: 'video', id: 'g-video', asset: { url: '', mime: 'video/mp4', name: '生成视频.mp4', state: 'pending', width: 1280, height: 720 } },
  { kind: 'citations', id: 'g-cites', items: CITES },
  { kind: 'task', id: 'g-task', taskId: 'demo-task-001' },
  { kind: 'error', id: 'g-err', message: '账号 ChatGPT · demo@example.com 触发频率限制，已自动切换到其他账号。' }
]

/** 模拟流式用的长文本 */
export const STREAM_DEMO = `### 流式渲染演示

下面这段内容会逐字出现，用来检查**光标**、未闭合代码块、表格与公式在流式过程中不会闪烁。

| 平台 | 首 token 延迟 | 备注 |
| --- | ---: | --- |
| ChatGPT | 420 ms | SSE v1 delta |
| Claude | 380 ms | content_block_delta |
| DeepSeek | 510 ms | fragments APPEND |

质能方程 \\(E = mc^2\\)，以及高斯积分：

$$
\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}
$$

\`\`\`js
for (let i = 0; i < 3; i++) {
  console.log('荔枝Pro 🍒', i)
}
\`\`\`

完成 ✅
`

export const DEMO_ATTACHMENTS: LzAsset[] = [
  demoImage('附件图', 280, 400, 300),
  { url: 'lizhi-asset://report.pdf', mime: 'application/pdf', name: '研究报告.pdf', bytes: 3_210_000, state: 'ready' }
]
