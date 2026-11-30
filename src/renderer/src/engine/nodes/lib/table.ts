/** 表格导出（纯函数，可单测） */

export type TableData = string[][]

function csvCell(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
}

/** 首行为表头 */
export function tableToCsv(rows: TableData): string {
  return rows.map((r) => r.map(csvCell).join(',')).join('\n')
}

export function tableToMarkdown(rows: TableData, align?: ('left' | 'center' | 'right' | null)[]): string {
  if (!rows.length) return ''
  const cols = Math.max(...rows.map((r) => r.length))
  const esc = (v: string) => v.replace(/\|/g, '\\|').replace(/\n/g, '<br>')
  const line = (r: string[]) => '| ' + Array.from({ length: cols }, (_, i) => esc(r[i] ?? '')).join(' | ') + ' |'
  const delim =
    '| ' +
    Array.from({ length: cols }, (_, i) => {
      const a = align?.[i]
      return a === 'center' ? ':---:' : a === 'right' ? '---:' : a === 'left' ? ':---' : '---'
    }).join(' | ') +
    ' |'
  return [line(rows[0]), delim, ...rows.slice(1).map(line)].join('\n')
}

/** 从 DOM 表格读出文本矩阵 */
export function readTable(table: HTMLTableElement): { rows: TableData; align: ('left' | 'center' | 'right' | null)[] } {
  const rows: TableData = []
  const align: ('left' | 'center' | 'right' | null)[] = []
  table.querySelectorAll('tr').forEach((tr, ri) => {
    const r: string[] = []
    tr.querySelectorAll('th,td').forEach((cell, ci) => {
      r.push((cell as HTMLElement).innerText.trim())
      if (ri === 0) {
        const a = (cell as HTMLElement).style.textAlign || cell.getAttribute('align')
        align[ci] = a === 'left' || a === 'center' || a === 'right' ? a : null
      }
    })
    rows.push(r)
  })
  return { rows, align }
}
