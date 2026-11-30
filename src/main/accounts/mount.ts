/**
 * 账号视图挂载状态机（纯函数，便于单测；FIXPLAN #33 方案 3）。
 *
 * 三种挂载：
 *  - host：挂在主窗口（用户正在看原网页）；
 *  - parked：挂在隐藏的停车窗口（不空闲：发送 / 捕获 / 截图 / 刚加载 / 回合未收尾）；
 *  - detached：空闲时从停车窗口摘下（webContents 保留，不销毁、不重载、登录态保留），不再占合成层 / WindowServer。
 * 只在 idle.ts 判定为空闲时摘下（空闲的前提是没有未收尾回合、没有截图、最近 10 秒无捕获活动），所以摘下期间不会有网络流捕获。
 * 任何发送 / 捕获 / 截图 / 显示原网页都先挂回，从 detached 挂回后要等一帧再操作。
 */

export type MountState = 'host' | 'parked' | 'detached'

export interface MountInput {
  /** 原网页正显示在主窗口 */
  shown: boolean
  /** idle.ts 判定为空闲（且已进入空闲节流） */
  idle: boolean
  /** 进行中的截图数（防御：截图中绝不摘下） */
  capturing?: number
}

/** 当前应处的挂载状态 */
export function mountFor(i: MountInput): MountState {
  if (i.shown) return 'host'
  if (i.idle && !(i.capturing && i.capturing > 0)) return 'detached'
  return 'parked'
}

export type MountOp = 'detach' | 'attachParking' | 'attachHost'

/** 从 from 到 to 需要的操作（按顺序执行）；同状态为空 */
export function mountOps(from: MountState, to: MountState): MountOp[] {
  if (from === to) return []
  const ops: MountOp[] = []
  if (from !== 'detached') ops.push('detach')
  if (to === 'parked') ops.push('attachParking')
  else if (to === 'host') ops.push('attachHost')
  return ops
}

/** 从摘下状态挂回后需要等一帧（让合成器出帧、页面变可见）再发送 / 截图 */
export function needsFrame(from: MountState, to: MountState): boolean {
  return from === 'detached' && to !== 'detached'
}
