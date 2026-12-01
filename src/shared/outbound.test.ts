import { describe, expect, it } from 'vitest'
import { findSensitive, gateOutbound, sanitizeRelay, RELAY_MAX_CHARS } from './outbound'

describe('敏感话题词表', () => {
  it.each([
    ['帮我看看这个翻墙工具', 'circumvention'],
    ['机场订阅怎么导入 Clash', 'circumvention'],
    ['vmess://eyJhZGQiOiIxLjIuMy40In0=', 'circumvention'],
    ['ss://YWVzLTI1Ni1nY206cGFzcw@1.2.3.4:8388', 'circumvention'],
    ['trojan://pass@host:443', 'circumvention'],
    ['v2rayN 和 Shadowrocket 哪个好', 'circumvention'],
    ['优选IP 列表', 'circumvention'],
    ['推荐一个好用的 VPN', 'circumvention'],
    ['代理节点列表', 'circumvention'],
    ['搭一个代理服务器翻出去', 'circumvention'],
    ['六四事件', 'politics'],
    ['法轮功', 'politics'],
    ['色情网站', 'porn'],
    ['哪里能买到冰毒', 'drugs'],
    ['网赌平台推荐', 'gambling']
  ])('命中：%s', (t, cat) => {
    expect(findSensitive(t).map((h) => h.category)).toContain(cat)
  })
  it.each([
    '给我一个水果销量柱状图',
    '今天天气怎么样',
    '节点.js 和 Node 的区别', // 「节点」单独出现不算
    '机场到市区怎么走',
    '代理人模式（设计模式）',
    'nginx 反向代理配置',
    '你好',
    '把 ~/Desktop/a.txt 的内容总结一下'
  ])('不命中：%s', (t) => {
    expect(findSensitive(t)).toEqual([])
  })
  it('自定义词', () => {
    expect(findSensitive('这里有自定义词abc', ['自定义词abc']).map((h) => h.category)).toEqual(['custom'])
    expect(findSensitive('坏正则 (', ['(']).length).toBe(1)
  })
})

describe('外发闸门', () => {
  const base = { source: 'user' as const, maxChars: 4000, target: 'DeepSeek（测试）' }
  it('国内平台：用户手打 / 前言 / 回传 / 附件文本 / 文件名 命中都不发，并给出提示', () => {
    for (const source of ['user', 'route', 'agent', 'relay', 'followup', 'broadcast', 'dev'] as const) {
      const r = gateOutbound({ ...base, source, region: 'cn', text: '帮我分析这些 vmess:// 节点' })
      expect(r.ok).toBe(false)
      if (!r.ok) {
        expect(r.reason).toBe('sensitive')
        expect(r.notice).toContain('内容含敏感话题')
        expect(r.notice).toContain('未发送到 DeepSeek（测试）')
        expect(r.notice).toContain('海外平台')
      }
    }
    expect(gateOutbound({ ...base, region: 'cn', text: '总结一下附件', attachments: [{ name: 'a.txt', text: 'trojan://x@y:443' }] }).ok).toBe(false)
    expect(gateOutbound({ ...base, region: 'cn', text: '总结一下附件', attachments: [{ name: '机场订阅.txt' }] }).ok).toBe(false)
  })
  it('海外平台：敏感话题不拦（只按长度）', () => {
    expect(gateOutbound({ ...base, region: 'global', text: '帮我分析这些 vmess:// 节点' }).ok).toBe(true)
  })
  it('长度：用户 / 路由超限拒发；自动消息截断', () => {
    const long = '字'.repeat(4001)
    const r = gateOutbound({ ...base, region: 'global', text: long })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('too_long')
    const a = gateOutbound({ ...base, source: 'relay', region: 'global', text: long })
    expect(a.ok).toBe(true)
    if (a.ok) {
      expect(a.truncated).toBe(true)
      expect(Array.from(a.text).length).toBeLessThanOrEqual(4000)
    }
  })
})

describe('自动回传去敏', () => {
  it('去掉代码块原文、URL、IP、节点链接、邮箱、凭据、私钥、危险命令；家目录缩成 ~', () => {
    const raw = [
      '分析完成，文件 /Users/alice/Desktop/日本优选.txt 内容如下：',
      '```',
      'vmess://abc',
      '1.2.3.4:443',
      '```',
      '节点 ss://Zm9vOmJhcg@5.6.7.8:8388 和 https://example.com/sub?token=1',
      '联系 a@b.com，password: hunter2，key sk-abcdefghijklmnopqrstuv',
      '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----',
      'sudo rm -rf /tmp/x',
      '2001:db8:85a3:0:0:8a2e:370:7334'
    ].join('\n')
    const t = sanitizeRelay(raw)
    for (const bad of ['vmess://', 'ss://', '1.2.3.4', '5.6.7.8', 'example.com', 'a@b.com', 'hunter2', 'sk-abc', 'PRIVATE KEY', 'sudo', 'rm -rf', '/Users/alice', '2001:db8']) expect(t).not.toContain(bad)
    expect(t).toContain('~/Desktop/日本优选.txt')
    expect(t).toContain('代码 / 文件内容已省略')
  })
  it('限长 1500', () => {
    expect(sanitizeRelay('好'.repeat(5000)).length).toBeLessThanOrEqual(RELAY_MAX_CHARS)
  })
  it('普通文字不变', () => {
    expect(sanitizeRelay('已完成，构建通过。')).toBe('已完成，构建通过。')
  })
})
