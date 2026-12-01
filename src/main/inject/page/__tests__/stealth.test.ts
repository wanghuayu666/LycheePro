import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { createStealth, filterStack, nativeSource } from '../stealth'

/** 每个用例一个全新的 realm（vm 上下文），不污染测试进程 */
function realm(): Record<string, any> {
  return runInNewContext(`({
    Function, Reflect, Proxy, WeakMap, Object,
    api: { fetch: function fetch(a, b) { return 'native:' + a }, other: 1 },
    Proto: (function () { function X() {} X.prototype.open = function open(m, u) { return 'open:' + m + u }; return X })(),
    Getter: (function () { const o = {}; Object.defineProperty(o, 'contentWindow', { get: function () { return 'raw' }, enumerable: true, configurable: true }); return o })(),
    Ctor: (function () { function EventSource(u) { if (!new.target) throw new TypeError('Illegal constructor'); this.url = u } EventSource.CLOSED = 2; return EventSource })(),
    owner: {}
  })`)
}

describe('toString 伪装', () => {
  it('Function.prototype.toString 一次性替换，自身也是原生外观', () => {
    const r = realm()
    const st = createStealth(r as never)
    expect(createStealth(r as never)).toBe(st)
    const ts = r.Function.prototype.toString
    expect(ts.call(ts)).toBe('function toString() { [native code] }')
    expect(ts.name).toBe('toString')
    expect('prototype' in ts).toBe(false)
    const d = Object.getOwnPropertyDescriptor(r.Function.prototype, 'toString')!
    expect(d.enumerable).toBe(false)
    expect(d.writable).toBe(true)
    // 未登记的函数照常返回源码
    expect(ts.call(r.api.fetch)).toContain("'native:'")
  })

  it('hookMethod：Proxy 保持 name / length / 描述符 / 无 prototype，toString 原生', () => {
    const r = realm()
    const st = createStealth(r as never)
    const before = Object.getOwnPropertyDescriptor(r.api, 'fetch')!
    const seen: unknown[] = []
    const undo = st.hookMethod(r.api, 'fetch', (orig, self, args) => {
      seen.push(args[0])
      return Reflect.apply(orig, self, args)
    })
    const f = r.api.fetch
    expect(f('x')).toBe('native:x')
    expect(seen).toEqual(['x'])
    expect(f.name).toBe('fetch')
    expect(f.length).toBe(2)
    expect(r.Function.prototype.toString.call(f)).toBe(nativeSource('fetch'))
    const after = Object.getOwnPropertyDescriptor(r.api, 'fetch')!
    expect([after.writable, after.enumerable, after.configurable]).toEqual([before.writable, before.enumerable, before.configurable])
    expect(Object.keys(r.api)).toEqual(['fetch', 'other'])
    undo()
    expect(r.api.fetch).toBe(before.value)
  })

  it('原型方法', () => {
    const r = realm()
    const st = createStealth(r as never)
    st.hookMethod(r.Proto.prototype, 'open', (orig, self, args) => Reflect.apply(orig, self, args))
    expect(new r.Proto().open('GET', '/a')).toBe('open:GET/a')
    expect(r.Function.prototype.toString.call(r.Proto.prototype.open)).toBe('function open() { [native code] }')
  })

  it('hookGetter：保留 enumerable / configurable，getter 外观为 get xxx', () => {
    const r = realm()
    const st = createStealth(r as never)
    st.hookGetter(r.Getter, 'contentWindow', (orig) => `wrapped:${orig()}`)
    expect(r.Getter.contentWindow).toBe('wrapped:raw')
    const d = Object.getOwnPropertyDescriptor(r.Getter, 'contentWindow')!
    expect(d.enumerable).toBe(true)
    expect(d.configurable).toBe(true)
    expect(r.Function.prototype.toString.call(d.get)).toBe('function get contentWindow() { [native code] }')
  })

  it('hookCtor：new 走 after，constructor / instanceof / 静态常量一致，不带 new 照原样抛错', () => {
    const r = realm()
    r.owner.EventSource = r.Ctor
    const st = createStealth(r as never)
    const made: unknown[] = []
    st.hookCtor(r.owner, 'EventSource', (inst, args) => made.push([(inst as { url: string }).url, args.length]))
    const ES = r.owner.EventSource
    const es = new ES('/s')
    expect(made).toEqual([['/s', 1]])
    expect(es instanceof ES).toBe(true)
    expect(es.constructor).toBe(ES)
    expect(ES.CLOSED).toBe(2)
    expect(ES.name).toBe('EventSource')
    expect(r.Function.prototype.toString.call(ES)).toBe('function EventSource() { [native code] }')
    expect(() => ES('/s')).toThrow('Illegal constructor')
  })

  it('经钩子抛出的错误：栈里去掉钩子帧', () => {
    const stack = ['TypeError: Failed to fetch', '    at Object.apply (<anonymous>:1:2345)', '    at hooked (<anonymous>:1:999)', '    at loadData (https://chat.example.com/app.js:10:5)'].join('\n')
    expect(filterStack(stack)).toBe('TypeError: Failed to fetch\n    at loadData (https://chat.example.com/app.js:10:5)')
    expect(filterStack('Error: x')).toBe('Error: x')
  })
})
