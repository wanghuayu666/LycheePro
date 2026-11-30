/**
 * 开发用画廊页：用一组示例 LzBlock 覆盖所有 kind，可切换皮肤 / 平台 / 深色，并模拟流式。
 * UI 模块在开发菜单中挂载（layout/GalleryView）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { PLATFORMS, PLATFORM_LABEL, type LzBlock, type Platform } from '@shared/types'
import { EngineMessage, EngineUserContent } from '../EngineMessage'
import { DEMO_ATTACHMENTS, GALLERY_BLOCKS, STREAM_DEMO } from './galleryFixtures'
import './blocks.css'

function Seg<T extends string>(props: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <span className="lz-seg">
      {props.options.map((o) => (
        <button key={o.value} type="button" className={props.value === o.value ? 'is-on' : undefined} onClick={() => props.onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </span>
  )
}

export function BlocksGallery() {
  const [platform, setPlatform] = useState<Platform>('chatgpt')
  const [dark, setDark] = useState(false)
  const [card, setCard] = useState(true)
  const [stream, setStream] = useState<{ blocks: LzBlock[]; running: boolean }>({ blocks: [], running: false })
  const timer = useRef<number | undefined>(undefined)

  // 深色只在画廊页内生效，离开时还原
  useEffect(() => {
    const el = document.documentElement
    const had = el.classList.contains('dark')
    if (dark) el.classList.add('dark')
    else el.classList.remove('dark')
    return () => {
      if (had) el.classList.add('dark')
      else el.classList.remove('dark')
    }
  }, [dark])

  const startStream = useCallback(() => {
    window.clearInterval(timer.current)
    let i = 0
    let thinkingDone = false
    const think = '先想想用户要什么：一段包含表格、公式、代码的回复，用来检查流式渲染是否平滑。'
    setStream({ blocks: [{ kind: 'thinking', id: 's-think', text: '' }], running: true })
    timer.current = window.setInterval(() => {
      if (!thinkingDone) {
        i += 3
        const t = think.slice(0, i)
        if (i >= think.length) {
          thinkingDone = true
          i = 0
          setStream({ blocks: [{ kind: 'thinking', id: 's-think', text: think, seconds: 2 }, { kind: 'markdown', id: 's-md', text: '' }], running: true })
          return
        }
        setStream({ blocks: [{ kind: 'thinking', id: 's-think', text: t }], running: true })
        return
      }
      i += 4 + Math.floor(Math.random() * 6)
      const done = i >= STREAM_DEMO.length
      setStream((s) => ({
        blocks: [s.blocks[0], { kind: 'markdown', id: 's-md', text: STREAM_DEMO.slice(0, i) }],
        running: !done
      }))
      if (done) window.clearInterval(timer.current)
    }, 40)
  }, [])

  useEffect(() => () => window.clearInterval(timer.current), [])

  return (
    <div className="lz-gallery-page" style={{ maxWidth: 860, margin: '0 auto', padding: '16px 24px 80px', display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div
        style={{
          position: 'sticky', top: 0, zIndex: 10, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, padding: '10px 12px',
          background: dark ? '#18181b' : '#ffffff', border: '1px solid rgba(0,0,0,.08)', borderRadius: 12, fontSize: 13, color: dark ? '#e4e4e7' : '#18181b'
        }}
      >
        <span>平台</span>
        <Seg value={platform} onChange={setPlatform} options={PLATFORMS.map((p) => ({ value: p, label: PLATFORM_LABEL[p] }))} />
        <Seg value={dark ? 'dark' : 'light'} onChange={(v) => setDark(v === 'dark')} options={[{ value: 'light', label: '浅色' }, { value: 'dark', label: '深色' }]} />
        <Seg value={card ? 'card' : 'bare'} onChange={(v) => setCard(v === 'card')} options={[{ value: 'card', label: '回复卡' }, { value: 'bare', label: '无卡片' }]} />
        <button type="button" className="lz-btn-sm" onClick={startStream} style={{ marginLeft: 'auto' }}>
          {stream.running ? '流式中…' : '模拟流式'}
        </button>
      </div>

      <section style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <div style={{ maxWidth: '75%', background: dark ? '#27272a' : '#f4f4f5', color: dark ? '#e4e4e7' : '#18181b', borderRadius: 18, padding: '10px 14px', fontSize: 15 }}>
          <EngineUserContent text={'帮我把这些都演示一遍：公式、表格、图表、架构图、特效和 React 组件。'} attachments={DEMO_ATTACHMENTS} />
        </div>
      </section>

      {stream.blocks.length > 0 && (
        <EngineMessage message={{ platform }} nodes={stream.blocks} streaming={stream.running} card={card} />
      )}

      <EngineMessage message={{ platform }} nodes={GALLERY_BLOCKS} streaming={false} card={card} />
    </div>
  )
}
