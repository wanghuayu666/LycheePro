/**
 * 荔枝Pro主界面：左栏（账号 / 会话）+ 中栏（对话 / 设置 / 画廊）+ 右栏任务中心。
 */
import { Component, useEffect, type ErrorInfo, type ReactNode } from 'react'
import { ChatView } from '@/chat/ChatView'
import { GalleryView } from '@/layout/GalleryView'
import { Sidebar } from '@/layout/Sidebar'
import { SettingsView } from '@/settings/SettingsView'
import { bootstrap, useUi } from '@/store/stores'
import { TaskCenter, TaskRail } from '@/taskcenter/TaskCenter'

/** 防止某个视图渲染出错导致整窗白屏 */
class ErrorBoundary extends Component<{ children: ReactNode; resetKey: string }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[荔枝Pro] 渲染出错', error, info.componentStack)
  }
  componentDidUpdate(prev: { resetKey: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null })
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <p className="text-[14px] font-medium text-ink">这个页面出错了</p>
        <pre className="max-w-xl overflow-auto rounded-xl bg-sunken px-3 py-2 text-left font-mono text-[11px] text-ink-secondary">{this.state.error.message}</pre>
        <button type="button" className="press rounded-full bg-hover px-4 py-1.5 text-[13px] hover:bg-active" onClick={() => this.setState({ error: null })}>
          重试
        </button>
      </div>
    )
  }
}

export function App() {
  const view = useUi((s) => s.view)
  const taskOpen = useUi((s) => s.taskCenterOpen)

  useEffect(() => bootstrap(), [])

  // ⌘N 新会话、⌘, 设置、⌘I 任务中心
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return
      const ui = useUi.getState()
      if (e.key === ',') {
        e.preventDefault()
        ui.openSettings()
      } else if (e.key.toLowerCase() === 'i') {
        e.preventDefault()
        ui.toggleTaskCenter()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="flex h-full w-full overflow-hidden bg-canvas">
      <Sidebar />
      <main className="flex min-w-0 flex-1 overflow-hidden border-l border-line bg-main">
        <ErrorBoundary resetKey={view}>
          {view === 'settings' ? <SettingsView /> : view === 'gallery' ? <GalleryView /> : <ChatView />}
        </ErrorBoundary>
        {view === 'chat' && (
          <ErrorBoundary resetKey="tasks">
            {taskOpen ? <TaskCenter /> : <TaskRail />}
          </ErrorBoundary>
        )}
      </main>
    </div>
  )
}
