import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/** 合并类名并解决 Tailwind 冲突（后者优先） */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
