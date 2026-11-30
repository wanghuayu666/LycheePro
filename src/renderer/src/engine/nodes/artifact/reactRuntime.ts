/**
 * 内置 React 运行时：把 node_modules 里 React 19 的生产版 CJS 源码以 ?raw 方式打进一个独立 chunk，
 * 在沙箱里用一个极简 require() 装配出 window.React / window.ReactDOM。离线也能跑 React artifact。
 * （React 19 已不再发布 UMD 包，所以这样做。）
 */
import reactSrc from '../../../../../../node_modules/react/cjs/react.production.js?raw'
import schedulerSrc from '../../../../../../node_modules/scheduler/cjs/scheduler.production.js?raw'
import reactDomSrc from '../../../../../../node_modules/react-dom/cjs/react-dom.production.js?raw'
import reactDomClientSrc from '../../../../../../node_modules/react-dom/cjs/react-dom-client.production.js?raw'
import { escapeScript } from './srcdoc'

let cached: string | null = null

export function buildReactRuntimeScript(): string {
  if (cached) return cached
  const def = (name: string, src: string) => `${JSON.stringify(name)}:function(module,exports,require){${src}\n}`
  const script = `(function(){var process={env:{NODE_ENV:'production'}};
var defs={${[
    def('react', reactSrc),
    def('scheduler', schedulerSrc),
    def('react-dom', reactDomSrc),
    def('react-dom/client', reactDomClientSrc)
  ].join(',\n')}};
var cache={};function req(n){if(cache[n])return cache[n].exports;var f=defs[n];if(!f)throw new Error('沙箱内没有模块：'+n);var m={exports:{}};cache[n]=m;f.call(m.exports,m,m.exports,req);return m.exports}
window.React=req('react');var dom=req('react-dom'),client=req('react-dom/client');window.ReactDOM=Object.assign({},dom,client);})();`
  cached = escapeScript(script)
  return cached
}
