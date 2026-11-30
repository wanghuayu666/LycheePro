/**
 * 与消息显示引擎的唯一接触点：消息正文一律交给引擎渲染（EngineMessage / EngineUserContent），
 * 任务块（kind: 'task'）通过 renderTask 渲染成荔枝Pro的紧凑任务卡。
 */
import { useMemo, type ReactNode } from 'react'
import type { LzBlock, LzMessage } from '@shared/types'
import { displayBlocks } from '@shared/clean'
import { EngineMessage, EngineUserContent } from '@/engine'
import { useChat } from '@/store/stores'
import { DispatchActionCard, DispatchNoticeCard, TaskInlineCard } from '@/taskcenter/taskParts'

/** 派单提示（未派单的原因）借用任务块的位置，画成白色任务卡样式 */
const NOTICE = 'notice:'
/** 带按钮的派单卡（error 块带 action）：需要会话 / 消息 / 块 id 才能找到块并回写结果 */
const ACTION = 'dcard:'
const renderTask = (taskId: string): ReactNode => {
  if (taskId.startsWith(NOTICE)) return <DispatchNoticeCard message={taskId.slice(NOTICE.length)} />
  if (taskId.startsWith(ACTION)) {
    const [conversationId = '', messageId = '', blockId = ''] = taskId.slice(ACTION.length).split('|')
    return <DispatchActionCard conversationId={conversationId} messageId={messageId} blockId={blockId} />
  }
  return <TaskInlineCard taskId={taskId} />
}

function noticeCards(blocks: LzBlock[], m: Pick<LzMessage, 'id' | 'conversationId'>): LzBlock[] {
  if (!blocks.some((b) => b.kind === 'error' && b.dispatch)) return blocks
  return blocks.map((b) =>
    b.kind === 'error' && b.dispatch
      ? { kind: 'task', id: b.id, taskId: b.action ? `${ACTION}${m.conversationId}|${m.id}|${b.id}` : NOTICE + b.message }
      : b
  )
}

/** 旧消息没有 sentText 时：它前面那条用户消息（含回传）的原文 */
function usePrevUserText(m: LzMessage): string {
  return useChat((s) => {
    if (m.sentText !== undefined || m.role !== 'assistant') return ''
    const list = s.messages[m.conversationId] ?? []
    const i = list.findIndex((x) => x.id === m.id)
    for (let k = i - 1; k >= 0; k--) {
      const u = list[k]!
      if (u.role === 'user') return u.blocks.map((b) => (b.kind === 'markdown' ? b.text : '')).filter(Boolean).join('\n\n')
    }
    return ''
  })
}

/**
 * 对话框里实际显示的块：去掉网页回显的「荔枝Pro与 AI 的沟通」（协议、任务码提示、用户原话、回传原文）、
 * 升级广告和 lizhi-task 任务单（由任务卡片代替）。只影响显示，不改存储；认不出的一律保留。
 */
export function useDisplayBlocks(m: LzMessage): LzBlock[] {
  const prev = usePrevUserText(m)
  return useMemo(() => noticeCards(m.role === 'assistant' && !m.direct ? displayBlocks(m, prev) : m.blocks, m), [m, m.blocks, m.sentText, m.rawText, prev])
}

export function AssistantBody({ message, streaming }: { message: LzMessage; streaming: boolean }) {
  const nodes = useDisplayBlocks(message)
  return <EngineMessage message={message} nodes={nodes} streaming={streaming} renderTask={renderTask} />
}

/** 用户消息正文：markdown 块拼成文本，附件交给 UserContent 预览 */
export function UserBody({ message }: { message: LzMessage }) {
  const text = message.blocks
    .map((b) => (b.kind === 'markdown' ? b.text : ''))
    .filter(Boolean)
    .join('\n\n')
  return <EngineUserContent text={text} attachments={message.attachments ?? []} />
}
