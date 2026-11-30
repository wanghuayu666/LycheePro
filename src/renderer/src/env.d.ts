/// <reference types="vite/client" />
import type { LizhiApi } from '@shared/api'

declare global {
  interface Window {
    /** preload 暴露的荔枝Pro API（src/preload/index.ts） */
    lizhi: LizhiApi
    /** 宿主辅助：拖入文件的本机路径、操作系统 */
    lizhiHost?: { pathForFile(file: File): string; platform: string }
  }
}

declare module '*.svg' {
  const src: string
  export default src
}

export {}
