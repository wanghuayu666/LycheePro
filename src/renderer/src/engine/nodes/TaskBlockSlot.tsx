/** 任务卡占位：内容由 UI 模块通过 render prop 注入（BlocksProvider.renderTask 或 props.render） */
import { memo, type ReactNode } from 'react'
import { ListTodo } from 'lucide-react'
import { useBlocksEnv } from './context'

export const TaskBlockSlot = memo(function TaskBlockSlot(props: { taskId: string; render?: (taskId: string) => ReactNode }) {
  const env = useBlocksEnv()
  const render = props.render ?? env.renderTask
  if (render) return <div className="lz-task-slot">{render(props.taskId)}</div>
  return (
    <div className="lz-task-slot is-default">
      <ListTodo size={15} />
      <span>任务 {props.taskId}</span>
    </div>
  )
})
