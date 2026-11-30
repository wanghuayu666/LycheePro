/**
 * 重型渲染引擎的懒加载单例：shiki（代码高亮）、mermaid（图）、echarts（图表）。
 * 全部按需 import()，首屏不加载。
 */
import type { Highlighter } from 'shiki'

/* ------------------------------------------------------------------ */
/* shiki                                                               */
/* ------------------------------------------------------------------ */

export type CodeTheme = 'github-light' | 'github-dark' | 'one-light' | 'one-dark-pro' | 'min-light' | 'vitesse-light' | 'vitesse-dark' | 'github-light-default' | 'github-dark-default'

let hlPromise: Promise<Highlighter> | null = null
const loadedLangs = new Set<string>()
const loadingLangs = new Map<string, Promise<void>>()
const loadedThemes = new Set<string>()
let bundledLangIds: Set<string> | null = null
let langAlias: Record<string, string> = {}

/** 常见别名补充（shiki 自带一部分） */
const EXTRA_ALIAS: Record<string, string> = {
  'c++': 'cpp', 'c#': 'csharp', cs: 'csharp', golang: 'go', 'objective-c': 'objc', objectivec: 'objc', sh: 'bash', shell: 'bash', zsh: 'bash',
  console: 'shellsession', ps: 'powershell', ps1: 'powershell', yml: 'yaml', py: 'python', python3: 'python', js: 'javascript', ts: 'typescript',
  rb: 'ruby', rs: 'rust', kt: 'kotlin', md: 'markdown', htm: 'html', xhtml: 'html', plist: 'xml', svg: 'xml', vue: 'vue', jsonc: 'jsonc',
  dockerfile: 'docker', tex: 'latex', mysql: 'sql', postgresql: 'sql', psql: 'sql', text: 'text', plaintext: 'text', txt: 'text', plain: 'text'
}

async function getHighlighter(): Promise<Highlighter> {
  if (!hlPromise) {
    hlPromise = (async () => {
      const [{ createHighlighter, bundledLanguagesInfo }, { createJavaScriptRegexEngine }] = await Promise.all([import('shiki'), import('shiki/engine/javascript')])
      bundledLangIds = new Set()
      for (const info of bundledLanguagesInfo) {
        bundledLangIds.add(info.id)
        for (const a of info.aliases ?? []) langAlias[a] = info.id
      }
      langAlias = { ...langAlias, ...EXTRA_ALIAS }
      return createHighlighter({ themes: [], langs: [], engine: createJavaScriptRegexEngine({ forgiving: true }) })
    })().catch((e) => {
      hlPromise = null
      throw e
    })
  }
  return hlPromise
}

/** 规范化语言名；不认识的返回 'text' */
export function normalizeLang(lang: string): string {
  const l = (lang || '').trim().toLowerCase().split(/[\s{]/)[0]
  if (!l) return 'text'
  const a = langAlias[l] ?? EXTRA_ALIAS[l] ?? l
  if (a === 'text') return 'text'
  if (bundledLangIds && !bundledLangIds.has(a)) return 'text'
  return a
}

/** 高亮为 HTML（shiki 输出已转义，可直接 innerHTML） */
export async function highlight(code: string, lang: string, theme: CodeTheme): Promise<string> {
  const hl = await getHighlighter()
  const id = normalizeLang(lang)
  if (id !== 'text' && !loadedLangs.has(id)) {
    let p = loadingLangs.get(id)
    if (!p) {
      p = hl
        .loadLanguage(id as Parameters<Highlighter['loadLanguage']>[0])
        .then(() => {
          loadedLangs.add(id)
        })
        .catch(() => undefined)
      loadingLangs.set(id, p)
    }
    await p
  }
  if (!loadedThemes.has(theme)) {
    await hl.loadTheme(theme as Parameters<Highlighter['loadTheme']>[0])
    loadedThemes.add(theme)
  }
  return hl.codeToHtml(code, { lang: loadedLangs.has(id) ? id : 'text', theme })
}

/* ------------------------------------------------------------------ */
/* mermaid                                                             */
/* ------------------------------------------------------------------ */

type MermaidApi = typeof import('mermaid').default
let mermaidPromise: Promise<MermaidApi> | null = null
let mermaidQueue: Promise<unknown> = Promise.resolve()
let mermaidSeq = 0

function getMermaid(): Promise<MermaidApi> {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid')
      .then((m) => m.default)
      .catch((e) => {
        mermaidPromise = null
        throw e
      })
  }
  return mermaidPromise
}

export type MermaidTheme = 'default' | 'neutral' | 'dark' | 'base' | 'forest'

/** 渲染 mermaid 为 SVG 字符串（串行执行，避免 initialize 互相干扰） */
export function renderMermaid(source: string, theme: MermaidTheme, fontFamily?: string): Promise<string> {
  const run = async () => {
    const mermaid = await getMermaid()
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme,
      fontFamily: fontFamily || '-apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif',
      suppressErrorRendering: true
    })
    const id = `lz-mmd-${++mermaidSeq}`
    try {
      await mermaid.parse(source)
      const { svg } = await mermaid.render(id, source)
      return svg
    } finally {
      // 渲染失败时 mermaid 会在 body 上留下临时节点
      document.getElementById(id)?.remove()
      document.getElementById('d' + id)?.remove()
    }
  }
  const p = mermaidQueue.then(run, run)
  mermaidQueue = p.catch(() => undefined)
  return p
}

/* ------------------------------------------------------------------ */
/* echarts                                                             */
/* ------------------------------------------------------------------ */

let echartsPromise: Promise<typeof import('echarts')> | null = null

export function getEcharts(): Promise<typeof import('echarts')> {
  if (!echartsPromise) {
    echartsPromise = import('echarts').catch((e) => {
      echartsPromise = null
      throw e
    })
  }
  return echartsPromise
}
