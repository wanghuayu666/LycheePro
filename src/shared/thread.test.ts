import { describe, expect, it } from 'vitest'
import { isThreadPath, isThreadUrl, sameThread, threadChanged, threadPath } from './thread'

describe('线程地址（唯一判断）', () => {
  it('归一：去 /u/N、末尾斜杠、query；ChatGPT 的 /g/xxx/c/id 归为 /c/id', () => {
    expect(threadPath('https://gemini.google.com/u/1/app/853ae2a8c0ffee12?hl=zh')).toBe('/app/853ae2a8c0ffee12')
    expect(threadPath('https://gemini.google.com/app/853ae2a8c0ffee12/')).toBe('/app/853ae2a8c0ffee12')
    expect(threadPath('https://chatgpt.com/g/g-abc/c/6750aaaa-bbbb-cccc')).toBe('/c/6750aaaa-bbbb-cccc')
    expect(threadPath('https://grok.com/c/11111111-2222?rid=x')).toBe('/c/11111111-2222')
    expect(threadPath('')).toBe('')
  })

  it('sameThread：同源 + 归一路径相同；Gemini /u/N 前缀不影响', () => {
    expect(sameThread('https://gemini.google.com/u/1/app/853ae2a8aaaa1111', 'https://gemini.google.com/app/853ae2a8aaaa1111')).toBe(true)
    expect(sameThread('https://chatgpt.com/c/abc12345', 'https://chatgpt.com/c/abc12345/')).toBe(true)
    expect(sameThread('https://chatgpt.com/g/g-x/c/abc12345', 'https://chatgpt.com/c/abc12345')).toBe(true)
    expect(sameThread('https://chatgpt.com/c/abc12345', 'https://grok.com/c/abc12345')).toBe(false)
    expect(sameThread('https://chatgpt.com/c/abc12345', 'https://chatgpt.com/c/def67890')).toBe(false)
    expect(sameThread('', 'https://chatgpt.com/')).toBe(false)
    // 页面内：相对地址按 base 解析
    expect(sameThread('/app/853ae2a8aaaa1111', 'https://gemini.google.com/u/2/app/853ae2a8aaaa1111', 'https://gemini.google.com/app')).toBe(true)
  })

  it('threadChanged：两边都有效且不是同一线程；发送前没有记录不算变化', () => {
    const HOME = 'https://chatgpt.com/c'
    expect(threadChanged(undefined, `${HOME}/abc12345`)).toBe(false)
    expect(threadChanged(`${HOME}/abc12345`, `${HOME}/abc12345/`)).toBe(false)
    expect(threadChanged(`${HOME}/abc12345`, `${HOME}/def67890`)).toBe(true)
    expect(threadChanged('https://gemini.google.com/app/853ae2a8aaaa1111', 'https://gemini.google.com/app/d25f599fbbbb2222')).toBe(true)
    expect(threadChanged('https://gemini.google.com/app/853ae2a8aaaa1111', 'https://gemini.google.com/u/0/app/853ae2a8aaaa1111')).toBe(false)
    expect(threadChanged('https://gemini.google.com/app', 'https://gemini.google.com/app/d25f599fbbbb2222')).toBe(true)
    expect(threadChanged('', 'https://gemini.google.com/app/x')).toBe(false)
  })

  it('isThreadPath：首页 / 新对话页不算具体线程', () => {
    expect(isThreadPath('/app')).toBe(false)
    expect(isThreadPath('/')).toBe(false)
    expect(isThreadPath('/new')).toBe(false)
    expect(isThreadPath('/app/d25f599fbbbb2222')).toBe(true)
    expect(isThreadPath('/a/chat/s/0a1b2c3d-4e5f')).toBe(true)
  })

  it('isThreadUrl：各平台会话页', () => {
    expect(isThreadUrl('chatgpt', 'https://chatgpt.com/c/6b0a9fd8-e0f8-83e8')).toBe(true)
    expect(isThreadUrl('chatgpt', 'https://chatgpt.com/')).toBe(false)
    expect(isThreadUrl('gemini', 'https://gemini.google.com/u/1/app/abc123def')).toBe(true)
    expect(isThreadUrl('deepseek', 'https://chat.deepseek.com/a/chat/s/abc-123')).toBe(true)
    expect(isThreadUrl('claude', undefined)).toBe(false)
  })
})
