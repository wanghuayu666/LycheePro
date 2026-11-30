/** 开发菜单：消息显示引擎的节点画廊 */
import { ArrowLeft } from 'lucide-react'
import { EngineGallery } from '@/engine'
import { useUi } from '@/store/stores'

export function GalleryView() {
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-main">
      <header className="drag-region flex h-[52px] shrink-0 items-center gap-3 px-4">
        <button
          type="button"
          onClick={() => useUi.getState().openSettings('about')}
          className="no-drag press inline-flex h-8 items-center gap-1.5 rounded-full border border-line bg-main px-3 text-[13px] text-ink shadow-soft hover:bg-hover"
        >
          <ArrowLeft className="size-3.5" /> 返回
        </button>
        <h1 className="text-[14px] font-semibold text-ink">消息块画廊</h1>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <EngineGallery />
      </div>
    </section>
  )
}
