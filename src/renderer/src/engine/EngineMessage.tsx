/**
 * <EngineMessage>：消息显示引擎的唯一渲染入口。对话框里的每条助手回复都只经它显示（荔枝Pro统一样式）。
 *   - nodes：要显示的引擎节点（通常就是 message.blocks；宿主可先做显示层过滤，如去掉回显）
 *   - 组件节点统一经 WidgetHost；任务卡等宿主内容经 renderTask 注入
 * <EngineUserContent>：用户消息（文字 + 附件预览），同一套样式。
 */
import { memo, type ReactNode } from 'react'
import type { EngineAsset, EngineMessage as EngineMessageT, EngineNode } from '../../../engine/core/types'
import { MessageBlocks, UserContent } from './nodes/MessageBlocks'

export interface EngineMessageProps {
  message: Pick<EngineMessageT, 'platform'>
  /** 要显示的节点（缺省为 message.blocks） */
  nodes: EngineNode[]
  streaming: boolean
  /** 是否画灰色圆角回复卡 */
  card?: boolean
  className?: string
  /** 任务卡渲染（kind 'task'） */
  renderTask?: (taskId: string) => ReactNode
  /** 资源下载失败时重试 */
  onRetryAsset?: (asset: EngineAsset, nodeId: string) => void
}

export const EngineMessage = memo(function EngineMessage(props: EngineMessageProps) {
  return (
    <MessageBlocks
      blocks={props.nodes}
      platform={props.message.platform}
      streaming={props.streaming}
      {...(props.card !== undefined ? { card: props.card } : {})}
      {...(props.className ? { className: props.className } : {})}
      {...(props.renderTask ? { renderTask: props.renderTask } : {})}
      {...(props.onRetryAsset ? { onRetryAsset: props.onRetryAsset } : {})}
    />
  )
})

export const EngineUserContent = UserContent
