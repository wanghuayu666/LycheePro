/**
 * 消息显示引擎 · 解码侧：平台适配器注册表。
 *
 * 每个平台一个适配器（adapters/<platform>.ts），包住该平台的流解码器（main/inject/parsers/<platform>.ts），
 * 把网络流解码成统一的引擎节点增量（EngineDelta）。按页面域名 / 地址 / 平台 id 自动选择适配器。
 * 新增平台：写一个 PlatformAdapter 并 registerAdapter(...)（内置的在本文件末尾注册）。
 */
import type { ParserCtx, StreamParser } from '../../main/inject/parsers/common'
import { chatgptAdapter } from './adapters/chatgpt'
import { claudeAdapter } from './adapters/claude'
import { deepseekAdapter } from './adapters/deepseek'
import { geminiAdapter } from './adapters/gemini'
import { grokAdapter } from './adapters/grok'
import type { Platform } from './types'

export type { ParserCtx as DecoderCtx, StreamParser as Decoder }

/** 生成请求的类别：new = 新一轮；resume = 续传（并入当前轮） */
export type RequestKind = 'new' | 'resume'

export interface PlatformAdapter {
  platform: Platform
  /** 该平台页面的域名 */
  hosts: RegExp
  /** 判定一个请求是不是生成请求（method 已转大写） */
  classify(method: string, url: string): RequestKind | null
  /** 为新的一轮创建流解码器：feed 网络流文本 / feedJson 结构化帧 → sink 产出引擎节点增量 */
  createDecoder(ctx: ParserCtx): StreamParser
}

const registry = new Map<Platform, PlatformAdapter>()

/** 注册（或替换）一个平台适配器 */
export function registerAdapter(a: PlatformAdapter): void {
  registry.set(a.platform, a)
}

/** 已注册的适配器 */
export function adapters(): PlatformAdapter[] {
  return [...registry.values()]
}

function hostOf(s: string): string {
  if (!/[/:]/.test(s)) return s
  try {
    return new URL(s).hostname
  } catch {
    return ''
  }
}

/** 页面地址 / 域名属于哪个平台（认不出返回 null） */
export function platformOf(urlOrHost: string): Platform | null {
  const host = hostOf(urlOrHost)
  if (!host) return null
  for (const a of registry.values()) if (a.hosts.test(host)) return a.platform
  return null
}

/** 按平台 id、页面地址或域名选适配器；认不出返回 null */
export function adapterFor(platformOrUrl: string | null | undefined): PlatformAdapter | null {
  if (!platformOrUrl) return null
  const byId = registry.get(platformOrUrl as Platform)
  if (byId) return byId
  const p = platformOf(platformOrUrl)
  return p ? (registry.get(p) ?? null) : null
}

/** 判定请求是不是该平台的生成请求 */
export function classifyRequest(platform: Platform, method: string, url: string): RequestKind | null {
  return registry.get(platform)?.classify(method.toUpperCase(), url) ?? null
}

/** 为一轮回复创建该平台的解码器 */
export function createDecoder(platform: Platform, ctx: ParserCtx): StreamParser {
  const a = registry.get(platform)
  if (!a) throw new Error(`没有注册平台适配器：${platform}`)
  return a.createDecoder(ctx)
}

for (const a of [chatgptAdapter, claudeAdapter, geminiAdapter, grokAdapter, deepseekAdapter]) registerAdapter(a)
