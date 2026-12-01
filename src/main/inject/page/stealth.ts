/**
 * 钩子隐身（FIXPLAN #36 ②）：页面里所有被改写的函数 / getter 统一走这里。
 *
 *  - 替换物一律是「包着原生函数的 Proxy」：name / length / 无 prototype / 不可 new / 原型链都与原生一致；
 *  - 登记到 WeakMap，并一次性把 Function.prototype.toString 换成同样的 Proxy（自身也登记），
 *    对登记过的函数返回 `function name() { [native code] }`；
 *  - 按原属性描述符（writable / enumerable / configurable）写回，不在 window 上留任何可枚举全局；
 *  - 经钩子抛出的错误，栈里去掉钩子自身的帧（脚本 sourceURL 为 <anonymous>，见 build.mjs）。
 *
 * 不依赖 DOM，可在 node（vitest）里对普通对象 / vm 上下文测试。
 */

type AnyFn = (...args: unknown[]) => unknown
type Realm = { Function: FunctionConstructor; Reflect: typeof Reflect; Proxy: ProxyConstructor; WeakMap: WeakMapConstructor }

/** 原生函数 toString 的外观 */
export function nativeSource(name: string): string {
  return `function ${name}() { [native code] }`
}

/** 钩子帧：Proxy 处理器（Object.apply / Object.construct / Object.get）与本脚本（sourceURL <anonymous>）里的帧 */
const OWN_FRAME_RE = /^\s*at (?:(?:Object|Reflect)\.(?:apply|construct|get)\b|.*\(<anonymous>:\d+:\d+\)$|<anonymous>:\d+:\d+$)/

/** 去掉错误栈里钩子自身的帧（保留首行消息与页面自己的帧） */
export function filterStack(stack: string): string {
  const lines = stack.split('\n')
  if (lines.length <= 1) return stack
  return [lines[0], ...lines.slice(1).filter((l) => !OWN_FRAME_RE.test(l))].join('\n')
}

function cleanError(e: unknown): unknown {
  try {
    if (e && typeof e === 'object' && typeof (e as Error).stack === 'string') {
      const d = Object.getOwnPropertyDescriptor(e, 'stack')
      if (!d || d.writable || d.set) (e as Error).stack = filterStack((e as Error).stack as string)
    }
  } catch {
    /* 冻结的错误对象 */
  }
  return e
}

export interface Stealth {
  /** 把函数登记为「原生」（toString 返回原生外观） */
  mask<T>(fn: T, name: string): T
  /** 是否已登记 */
  isMasked(fn: unknown): boolean
  /**
   * 改写方法：obj[key] 换成包着原函数的 Proxy。
   * wrap 收到 (原函数, this, 参数)；返回值即调用结果。按原描述符写回。返回撤销函数。
   */
  hookMethod<O extends object>(obj: O, key: PropertyKey, wrap: (orig: AnyFn, self: unknown, args: unknown[]) => unknown): () => void
  /** 改写 getter（保留 setter / enumerable / configurable）。返回撤销函数 */
  hookGetter<O extends object>(obj: O, key: PropertyKey, wrap: (origGet: () => unknown, self: unknown) => unknown): () => void
  /** 改写 setter（保留 getter）。返回撤销函数 */
  hookSetter<O extends object>(obj: O, key: PropertyKey, wrap: (origSet: (v: unknown) => void, self: unknown, v: unknown) => void): () => void
  /**
   * 改写构造函数：owner[key]（如 window.EventSource）换成 Proxy，new 时先构造原对象再交给 after；
   * 直接调用（不带 new）照原样抛错。prototype.constructor 指回 Proxy，静态常量随 Proxy 透传。
   */
  hookCtor<O extends object>(owner: O, key: PropertyKey, after: (inst: object, args: unknown[]) => void): () => void
}

const INSTANCES = new WeakMap<object, Stealth>()
/**
 * 「原生外观」登记表：所有 realm 共用（FIXPLAN #38）。子 realm（同源 iframe）的 toString 也查这张表，
 * 这样 `iframe.contentWindow.Function.prototype.toString.call(顶层的钩子函数)` 同样返回原生外观，跨 realm 不露源码。
 */
const SHARED_NAMES = new WeakMap<object, string>()

/**
 * 为一个 realm（默认当前 globalThis）安装统一的 toString 伪装，返回钩子工具。
 * 同一 realm 只安装一次（再次调用返回同一个实例），Function.prototype.toString 只替换一次。
 */
export function createStealth(realm: Realm = globalThis as unknown as Realm): Stealth {
  const hit = INSTANCES.get(realm.Function)
  if (hit) return hit
  const R = realm.Reflect
  const names = SHARED_NAMES
  const proto = realm.Function.prototype
  const tsDesc = Object.getOwnPropertyDescriptor(proto, 'toString')
  const origToString = (tsDesc?.value ?? proto.toString) as AnyFn
  const toStringProxy = new realm.Proxy(origToString, {
    apply(target, thisArg, args) {
      if (thisArg !== null && (typeof thisArg === 'function' || typeof thisArg === 'object')) {
        const s = names.get(thisArg as object)
        if (s !== undefined) return s
      }
      try {
        return R.apply(target, thisArg, args)
      } catch (e) {
        throw cleanError(e)
      }
    }
  })
  names.set(toStringProxy, nativeSource('toString'))
  Object.defineProperty(proto, 'toString', {
    value: toStringProxy,
    writable: tsDesc?.writable ?? true,
    enumerable: tsDesc?.enumerable ?? false,
    configurable: tsDesc?.configurable ?? true
  })

  const mask = <T>(fn: T, name: string): T => {
    if (fn && (typeof fn === 'function' || typeof fn === 'object')) names.set(fn as unknown as object, nativeSource(name))
    return fn
  }

  /** 原生函数的显示名：登记过的用登记名，否则取 name（getter 是 "get xxx"） */
  const nameOf = (fn: unknown, fallback: string): string => {
    const s = names.get(fn as object)
    if (s) return s.slice('function '.length, s.indexOf('(')).trim()
    const n = (fn as { name?: unknown })?.name
    return typeof n === 'string' && n ? n : fallback
  }

  /** 原生访问器的名字是「get xxx」/「set xxx」 */
  const accessorName = (n: string, kind: 'get' | 'set', key: PropertyKey): string => (n.startsWith(`${kind} `) ? n : `${kind} ${String(key)}`)

  const findDesc = (obj: object, key: PropertyKey): { owner: object; desc: PropertyDescriptor } | null => {
    for (let o: object | null = obj; o; o = Object.getPrototypeOf(o)) {
      const d = Object.getOwnPropertyDescriptor(o, key)
      if (d) return { owner: o, desc: d }
    }
    return null
  }

  const api: Stealth = {
    mask,
    isMasked: (fn) => !!fn && (typeof fn === 'function' || typeof fn === 'object') && names.has(fn as object),

    hookMethod(obj, key, wrap) {
      const own = Object.getOwnPropertyDescriptor(obj, key)
      const found = own ? { owner: obj, desc: own } : findDesc(obj, key)
      if (!found || typeof found.desc.value !== 'function') return () => undefined
      const orig = found.desc.value as AnyFn
      const p = new realm.Proxy(orig, {
        apply(target, thisArg, args) {
          try {
            return wrap(target as AnyFn, thisArg, args)
          } catch (e) {
            throw cleanError(e)
          }
        }
      })
      mask(p, nameOf(orig, String(key)))
      const desc = { ...found.desc, value: p }
      Object.defineProperty(obj, key, desc)
      return () => {
        const cur = Object.getOwnPropertyDescriptor(obj, key)
        if (cur?.value === p) {
          if (own) Object.defineProperty(obj, key, own)
          else delete (obj as Record<PropertyKey, unknown>)[key as never]
        }
      }
    },

    hookGetter(obj, key, wrap) {
      const d = Object.getOwnPropertyDescriptor(obj, key)
      if (!d?.get) return () => undefined
      const origGet = d.get
      const p = new realm.Proxy(origGet, {
        apply(target, thisArg) {
          try {
            return wrap(() => R.apply(target, thisArg, []), thisArg)
          } catch (e) {
            throw cleanError(e)
          }
        }
      })
      mask(p, accessorName(nameOf(origGet, ''), 'get', key))
      Object.defineProperty(obj, key, { ...d, get: p })
      return () => {
        if (Object.getOwnPropertyDescriptor(obj, key)?.get === p) Object.defineProperty(obj, key, d)
      }
    },

    hookSetter(obj, key, wrap) {
      const d = Object.getOwnPropertyDescriptor(obj, key)
      if (!d?.set) return () => undefined
      const origSet = d.set
      const p = new realm.Proxy(origSet, {
        apply(target, thisArg, args) {
          try {
            wrap((v) => void R.apply(target, thisArg, [v]), thisArg, args[0])
            return undefined
          } catch (e) {
            throw cleanError(e)
          }
        }
      })
      mask(p, accessorName(nameOf(origSet, ''), 'set', key))
      Object.defineProperty(obj, key, { ...d, set: p })
      return () => {
        if (Object.getOwnPropertyDescriptor(obj, key)?.set === p) Object.defineProperty(obj, key, d)
      }
    },

    hookCtor(owner, key, after) {
      const d = Object.getOwnPropertyDescriptor(owner, key)
      const Orig = d?.value as (new (...a: unknown[]) => object) | undefined
      if (!d || typeof Orig !== 'function') return () => undefined
      const p = new realm.Proxy(Orig, {
        construct(target, args, newTarget) {
          let inst: object
          try {
            inst = R.construct(target, args, newTarget === p ? target : newTarget) as object
          } catch (e) {
            throw cleanError(e)
          }
          try {
            after(inst, args)
          } catch {
            /* 旁路失败不影响页面 */
          }
          return inst
        },
        apply(target, thisArg, args) {
          try {
            return R.apply(target, thisArg, args)
          } catch (e) {
            throw cleanError(e)
          }
        }
      })
      mask(p, nameOf(Orig, String(key)))
      Object.defineProperty(owner, key, { ...d, value: p })
      // prototype.constructor 指回 Proxy（`new X().constructor === X` 照常成立）
      const pd = Orig.prototype ? Object.getOwnPropertyDescriptor(Orig.prototype, 'constructor') : undefined
      if (pd && pd.value === Orig) Object.defineProperty(Orig.prototype, 'constructor', { ...pd, value: p })
      return () => {
        if (Object.getOwnPropertyDescriptor(owner, key)?.value === p) Object.defineProperty(owner, key, d)
        if (pd && Orig.prototype) Object.defineProperty(Orig.prototype, 'constructor', pd)
      }
    }
  }
  INSTANCES.set(realm.Function, api)
  return api
}

let pageStealth: Stealth | null = null
/** 页面（当前 realm）的单例 */
export function stealth(): Stealth {
  if (!pageStealth) pageStealth = createStealth()
  return pageStealth
}
