/**
 * 页面注入层（每个网页 AI 账号的隐藏页面）与主进程之间的协议。
 *
 * 链路：页面 MAIN world 注入脚本 ──window.postMessage──▶ worker preload（isolated world）
 *        ──ipcRenderer.send(CAP_CH.up)──▶ 主进程 CaptureHub
 *        主进程 ──webContents.send(CAP_CH.down)──▶ preload ──postMessage──▶ MAIN world
 *
 * 页面侧只做「旁路读取 + 操作原生输入框」，不自己调用私有接口发消息。
 */
import type { LzDelta, Platform } from './types'

export const CAP_CH = {
  up: 'lz-cap:up',
  down: 'lz-cap:down'
} as const

/** postMessage 信封标识 */
export const CAP_SOURCE_PAGE = 'lizhi-page'
export const CAP_SOURCE_HOST = 'lizhi-host'

/** 页面 → 主进程 */
export type CapUp =
  | { type: 'hello'; platform: Platform | null; url: string; version: string }
  /** 一轮回复开始（检测到生成请求） */
  | { type: 'turn_start'; turnId: string; url: string }
  /** 结构化增量（L1） */
  | { type: 'turn_delta'; turnId: string; deltas: LzDelta[] }
  /** 一轮结束；页面紧接着定稿（turn_final） */
  | { type: 'turn_end'; turnId: string; status: number; nativeUrl?: string }
  /** 定稿：最终块序列（L1 没拿到正文时含 DOM 纯文本兜底） */
  | { type: 'turn_final'; turnId: string; deltas: LzDelta[]; raw?: string }
  /** 需要主进程下载资源（带 cookie，资源签名链接会过期），完成后把块的 asset 置为 ready */
  | { type: 'asset_request'; turnId: string; blockId: string; url: string; mime?: string; name?: string; sourceId?: string; dataUrl?: string }
  | { type: 'quota'; until?: number; text?: string }
  | { type: 'needs_login' }
  | { type: 'captcha' }
  /**
   * 风控信号（验证码 / 环境不安全 / 异常访问 / 请求过于频繁 / 拦截自动化）：主进程让该账号进入风控冷却、停止自动发送。
   * cleared=true：页面上的风控提示已消失（用户在原网页处理完）。
   */
  | { type: 'risk'; kind?: import('./riskProfile').RiskKind; reason?: string; cleared?: boolean; until?: number; evidence?: string; source?: 'net' | 'page'; endpoint?: string; definitive?: boolean }
  | { type: 'identity'; identity: string; model?: string }
  | { type: 'reply'; reqId: string; ok: boolean; result?: unknown; error?: string }
  /**
   * 可信输入（主进程用 webContents.insertText / sendInputEvent 操作页面，isTrusted），结果经 CapDown.host_reply 返回。
   * type_text：拟人输入（FIXPLAN #38：短消息按字打、长消息一次可信粘贴，见 shared/humanize.ts）；insert_text：一次插入（多行时行间 Shift+Enter）。
   * via=insert：本次不走打字 / 粘贴，直接一次插入（粘贴没生效时的重试）。
   * click：鼠标沿贝塞尔轨迹移到 (x,y) 再按下 / 抬起；vw / vh 为视口尺寸（无上次鼠标位置时选起点用）。
   * wheel：在 (x,y) 处滚 dy 像素（真实滚轮事件，正数向下）。
   * hidden：页面当前 document.visibilityState 为 hidden（主进程此时不模拟焦点，避免「hidden 却有焦点」的矛盾组合）。
   */
  | {
      type: 'input_request'
      reqId: string
      action: 'insert_text' | 'type_text' | 'key' | 'click' | 'wheel'
      text?: string
      key?: string
      x?: number
      y?: number
      via?: 'auto' | 'insert'
      vw?: number
      vh?: number
      dy?: number
      hidden?: boolean
    }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; text: string }
  /**
   * 沙盒 iframe 组件的完整文档（页面发给组件 iframe 的 HTML，原样）。
   * key 标识同一份文档；文档较大时分片（part 从 0 起，共 parts 片），元信息只在第 0 片上。
   * placeholderId / index 用来对上 widget(app) 块。
   */
  | {
      type: 'app_frame'
      key: string
      part: number
      parts: number
      html: string
      turnId?: string
      placeholderId?: string
      templateName?: string
      responseId?: string
      conversationId?: string
      title?: string
      height?: number
      url?: string
      mime?: string
      /** 该组件在所属回复里的序号（没有占位 id 时按顺序对上） */
      index?: number
    }
  /** 定稿后等了 20 秒仍没拿到组件文档（主进程标记为未能载入，不截图） */
  | { type: 'app_frame_miss'; turnId: string; blockId: string; placeholderId?: string }

/** 主进程 → 页面 */
export type CapDown =
  | { type: 'send'; reqId: string; text: string; files?: { name: string; mime: string; dataUrl: string }[]; options?: { deepThink?: boolean; search?: boolean; image?: boolean } }
  | { type: 'stop'; reqId: string }
  | { type: 'new_chat'; reqId: string }
  | { type: 'open_thread'; reqId: string; url: string }
  | { type: 'reload_page'; reqId: string }
  | { type: 'probe'; reqId: string }
  | { type: 'finalize'; reqId: string; turnId: string }
  /** 对 CapUp.input_request 的回应 */
  | { type: 'host_reply'; reqId: string; ok: boolean; error?: string }
  /** 主进程下载失败时请页面自己取（同源鉴权 / 已渲染的 <img>），以 reply{result:{dataUrl}} 返回 */
  | { type: 'fetch_asset'; reqId: string; url: string }
