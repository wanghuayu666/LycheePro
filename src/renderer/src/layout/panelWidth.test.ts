import { describe, expect, it } from 'vitest'
import {
  MAIN_MIN_WIDTH,
  SIDEBAR_WIDTH,
  TASK_CENTER_WIDTH,
  clampSidebarWidth,
  clampTaskCenterWidth,
  dragWidth,
  keyStep,
  layoutPanels,
  taskCenterMax,
  type LayoutInput
} from './panelWidth'

// 布局计算用固定偏好 288 / 420（与默认值无关），默认值单独测
const base: LayoutInput = {
  windowWidth: 1600,
  sidebarWidth: 288,
  taskCenterWidth: 420,
  sidebarCollapsed: false,
  taskCenterVisible: true,
  taskCenterOpen: true
}

describe('偏好宽度夹紧', () => {
  it('默认：侧栏 305、任务中心 304', () => {
    expect(SIDEBAR_WIDTH.default).toBe(305)
    expect(TASK_CENTER_WIDTH.default).toBe(304)
  })
  it('侧栏：默认 305，范围 240–480，非法值回默认', () => {
    expect(clampSidebarWidth(300)).toBe(300)
    expect(clampSidebarWidth(100)).toBe(240)
    expect(clampSidebarWidth(999)).toBe(480)
    expect(clampSidebarWidth(undefined)).toBe(305)
    expect(clampSidebarWidth(Number.NaN)).toBe(305)
    expect(clampSidebarWidth('300')).toBe(305)
    expect(clampSidebarWidth(300.6)).toBe(301)
  })
  it('任务中心：300–min(720, 窗口 50%)，非法值回默认 304', () => {
    expect(taskCenterMax(2000)).toBe(720)
    expect(taskCenterMax(1000)).toBe(500)
    expect(taskCenterMax(500)).toBe(300)
    expect(clampTaskCenterWidth(800, 2000)).toBe(720)
    expect(clampTaskCenterWidth(800, 1000)).toBe(500)
    expect(clampTaskCenterWidth(200, 2000)).toBe(300)
    expect(clampTaskCenterWidth(undefined, 2000)).toBe(304)
    expect(clampTaskCenterWidth(Infinity, 2000)).toBe(304)
  })
})

describe('按窗口布局两栏', () => {
  it('默认窗口 1412 + 默认宽度：305 / 304，主区 803', () => {
    const r = layoutPanels({ ...base, windowWidth: 1412, sidebarWidth: SIDEBAR_WIDTH.default, taskCenterWidth: TASK_CENTER_WIDTH.default })
    expect(r).toMatchObject({ sidebar: 305, taskCenter: 304 })
    expect(1412 - r.sidebar - r.taskCenter).toBe(803)
  })
  it('宽窗口：用偏好宽度，主区充足', () => {
    const r = layoutPanels(base)
    expect(r).toMatchObject({ sidebar: 288, taskCenter: 420 })
    expect(r.sidebarRange).toEqual({ min: 240, max: 480 })
    expect(r.taskCenterRange).toEqual({ min: 300, max: 720 })
  })
  it('窗口变窄：先缩任务中心，保证主区 ≥ 480', () => {
    const r = layoutPanels({ ...base, windowWidth: 1100 })
    // 288 + 420 + 480 = 1188 > 1100，超 88，全部由任务中心承担
    expect(r.sidebar).toBe(288)
    expect(r.taskCenter).toBe(332)
    expect(1100 - r.sidebar - r.taskCenter).toBe(MAIN_MIN_WIDTH)
  })
  it('任务中心到 300 后再缩侧栏', () => {
    const r = layoutPanels({ ...base, windowWidth: 1040 })
    // 任务中心缩到 300，还差 28 由侧栏承担
    expect(r.taskCenter).toBe(300)
    expect(r.sidebar).toBe(260)
    expect(1040 - r.sidebar - r.taskCenter).toBe(MAIN_MIN_WIDTH)
  })
  it('窗口极窄：两栏停在最小值', () => {
    const r = layoutPanels({ ...base, windowWidth: 800 })
    expect(r).toMatchObject({ sidebar: 240, taskCenter: 300 })
    expect(r.sidebarRange.max).toBe(240)
    expect(r.taskCenterRange.max).toBe(300)
  })
  it('任务中心偏好超过窗口 50% 时按 50% 显示', () => {
    const r = layoutPanels({ ...base, windowWidth: 1300, sidebarWidth: 240, taskCenterWidth: 720 })
    // 50% = 650；240 + 650 + 480 = 1370 > 1300 → 任务中心再缩 70
    expect(r.taskCenter).toBe(580)
    expect(r.sidebar).toBe(240)
  })
  it('范围扣除另一栏与主区最小宽度', () => {
    const r = layoutPanels({ ...base, windowWidth: 1300 })
    expect(r.sidebarRange.max).toBe(1300 - 480 - r.taskCenter)
    expect(r.taskCenterRange.max).toBe(Math.min(650, 1300 - 480 - r.sidebar))
  })
  it('收起状态固定 68 / 52，不受偏好影响；展开时恢复偏好', () => {
    const pref = { ...base, sidebarWidth: 400, taskCenterWidth: 600 }
    const closed = layoutPanels({ ...pref, sidebarCollapsed: true, taskCenterOpen: false })
    expect(closed).toMatchObject({ sidebar: 68, taskCenter: 52 })
    expect(layoutPanels(pref)).toMatchObject({ sidebar: 400, taskCenter: 600 })
  })
  it('收起一栏时另一栏可用空间变大', () => {
    const r = layoutPanels({ ...base, windowWidth: 1100, taskCenterOpen: false })
    expect(r.taskCenter).toBe(52)
    expect(r.sidebarRange.max).toBe(480)
    const s = layoutPanels({ ...base, windowWidth: 1100, sidebarCollapsed: true })
    expect(s.taskCenter).toBe(420)
    expect(s.taskCenterRange.max).toBe(Math.min(550, 1100 - 480 - 68))
  })
  it('设置页不显示任务中心：宽度 0，侧栏可用满范围', () => {
    const r = layoutPanels({ ...base, windowWidth: 1000, taskCenterVisible: false, sidebarWidth: 480 })
    expect(r.taskCenter).toBe(0)
    expect(r.sidebar).toBe(480)
  })
  it('窗口宽度非法时按 1412 处理', () => {
    expect(layoutPanels({ ...base, windowWidth: 0 })).toMatchObject({ sidebar: 288, taskCenter: 420 })
  })
})

describe('键盘步进与拖动', () => {
  const range = { min: 240, max: 480 }
  it('侧栏（右边缘）：→ 变宽、← 变窄，Shift 64', () => {
    expect(keyStep(288, 'ArrowRight', false, 1, range)).toBe(304)
    expect(keyStep(288, 'ArrowLeft', false, 1, range)).toBe(272)
    expect(keyStep(288, 'ArrowRight', true, 1, range)).toBe(352)
    expect(keyStep(288, 'ArrowLeft', true, 1, range)).toBe(240)
  })
  it('任务中心（左边缘）：← 变宽、→ 变窄', () => {
    const r = { min: 300, max: 720 }
    expect(keyStep(420, 'ArrowLeft', false, -1, r)).toBe(436)
    expect(keyStep(420, 'ArrowRight', false, -1, r)).toBe(404)
    expect(keyStep(420, 'ArrowLeft', true, -1, r)).toBe(484)
  })
  it('夹紧到范围；Home/End 到两端；其它键不处理', () => {
    expect(keyStep(476, 'ArrowRight', false, 1, range)).toBe(480)
    expect(keyStep(244, 'ArrowLeft', true, 1, range)).toBe(240)
    expect(keyStep(300, 'Home', false, 1, range)).toBe(240)
    expect(keyStep(300, 'End', false, 1, range)).toBe(480)
    expect(keyStep(300, 'Enter', false, 1, range)).toBeNull()
  })
  it('拖动：按方向换算并夹紧', () => {
    expect(dragWidth(288, 100, 150, 1, range)).toBe(338)
    expect(dragWidth(288, 100, 900, 1, range)).toBe(480)
    expect(dragWidth(420, 1000, 900, -1, { min: 300, max: 720 })).toBe(520)
    expect(dragWidth(420, 1000, 1300, -1, { min: 300, max: 720 })).toBe(300)
  })
})
