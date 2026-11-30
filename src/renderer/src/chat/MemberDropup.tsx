/**
 * 输入框上方的上拉选择胶囊：「网页 AI：xxx ▾」「执行 Agent：停止派单 ▾」。
 * 点击向上展开列表（头像 + 名称 + 副标题 + 状态点 + 勾选），键盘操作由 Radix 提供。
 * hideHeading：胶囊和菜单顶部都不显示 heading 文字（读屏名称与悬停说明仍带「heading：所选项」）。
 */
import { Fragment, type ReactNode } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { cn } from '@/lib/cn'
import { BrandLogo, type BrandId } from '@/ui/BrandLogo'
import { Menu, MenuContent, MenuLabel, MenuSeparator, MenuTrigger } from '@/ui/Menu'
import { StatusDot, type ConnectionStatus } from '@/ui/Status'

export interface DropupOption {
  key: string
  brand: BrandId
  /** 分段标题（与上一项不同时显示） */
  section?: string
  label: string
  /** 胶囊里显示的名称（默认同 label） */
  short?: string
  hint?: string
  status?: ConnectionStatus
  disabled?: boolean
}

export function MemberDropup({
  heading,
  options,
  selectedKey,
  onSelect,
  footer,
  emptyText,
  override,
  hideHeading = false
}: {
  heading: string
  options: DropupOption[]
  selectedKey: string
  onSelect: (key: string) => void
  footer?: ReactNode
  emptyText?: string
  /** 选中项不在列表里时（如多 Agent 并行）按钮上显示的内容 */
  override?: DropupOption
  /** 不显示 heading 文字（胶囊与菜单顶部），aria-label / title 照常保留 */
  hideHeading?: boolean
}) {
  const current = override ?? options.find((o) => o.key === selectedKey) ?? options[0]
  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          aria-label={`${heading}：${current?.label ?? ''}`}
          title={current ? `${heading}：${current.label}${current.hint ? ` · ${current.hint}` : ''}` : heading}
          className={cn(
            'group press inline-flex h-8 max-w-[48%] min-w-0 items-center gap-1.5 rounded-full border border-transparent bg-sunken pr-2.5 pl-1.5 text-[13px] text-ink-secondary transition-colors',
            'hover:bg-hover hover:text-ink data-[state=open]:border-line-strong data-[state=open]:bg-active data-[state=open]:text-ink'
          )}
        >
          {current && <BrandLogo brand={current.brand} px={20} />}
          {!hideHeading && <span className="shrink-0 text-ink-secondary">{heading}</span>}
          <span className="min-w-0 truncate font-medium text-ink">{current?.short ?? current?.label ?? '—'}</span>
          {current?.status && <StatusDot status={current.status} className="size-[7px] shrink-0 ring-2 ring-surface" />}
          <ChevronDown aria-hidden className="size-3.5 shrink-0 text-ink-secondary transition-transform duration-150 group-data-[state=open]:rotate-180" />
        </button>
      </MenuTrigger>
      <MenuContent side="top" align="start" sideOffset={8} aria-label={heading} className="max-h-[min(440px,60vh)] w-[300px] overflow-y-auto overscroll-contain p-2">
        {!hideHeading && <MenuLabel className="px-2 pt-1 pb-1.5">{heading}</MenuLabel>}
        <DropdownMenu.RadioGroup value={override ? '' : current?.key} onValueChange={onSelect}>
          {options.map((o, i) => (
            <Fragment key={o.key}>
            {o.section && o.section !== options[i - 1]?.section && (
              <p className={cn('px-2 pb-1 text-[12px] font-medium text-ink-secondary', i > 0 ? 'mt-1.5 border-t border-line pt-2' : 'pt-0.5')}>{o.section}</p>
            )}
            <DropdownMenu.RadioItem
              value={o.key}
              disabled={o.disabled}
              className={cn(
                'flex min-h-[40px] cursor-default items-center gap-2.5 rounded-lg px-2 py-1.5 text-[13px] leading-[18px] text-ink outline-none select-none',
                'transition-colors duration-100 data-[disabled]:opacity-40 data-[highlighted]:bg-hover data-[highlighted]:outline-solid data-[highlighted]:outline-2 data-[highlighted]:-outline-offset-2 data-[highlighted]:outline-status-online'
              )}
            >
              <BrandLogo brand={o.brand} px={26} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{o.label}</span>
                {o.hint && <span className="block truncate text-[12px] leading-4 text-ink-secondary">{o.hint}</span>}
              </span>
              {o.status && <StatusDot status={o.status} className="size-1.5 shrink-0" />}
              <span className="grid size-4 shrink-0 place-items-center">{o.key === current?.key && <Check className="size-3.5 text-status-online-ink" aria-hidden />}</span>
            </DropdownMenu.RadioItem>
            </Fragment>
          ))}
        </DropdownMenu.RadioGroup>
        {options.length <= 1 && emptyText && <p className="px-2 py-1.5 text-[12px] text-ink-secondary">{emptyText}</p>}
        {footer && (
          <>
            <MenuSeparator />
            {footer}
          </>
        )}
      </MenuContent>
    </Menu>
  )
}
