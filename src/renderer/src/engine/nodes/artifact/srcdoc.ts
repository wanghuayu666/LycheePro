/**
 * 生成 artifact 沙箱 iframe 的 srcdoc。
 *
 * iframe 使用 sandbox="allow-scripts allow-popups allow-modals allow-forms"（无 allow-same-origin），
 * 页面为不透明源，拿不到父页面的任何东西。与父页面只通过 postMessage 通讯：
 *   { __lz: 'artifact', id, type: 'height' | 'error' | 'open' | 'notice', ... }
 */
import { rewriteModules, transformJsx } from './jsx'

export type SandboxType = 'html' | 'react' | 'svg' | 'vega-lite'

export interface SandboxDocOptions {
  frameId: string
  type: SandboxType
  source: string
  allowNetwork?: boolean
  dark?: boolean
}

/** 防止源码里的 </script> / <!-- 打断外层 script */
export function escapeScript(code: string): string {
  return code.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--')
}

/** 沙箱公共引导脚本：高度上报、错误上报、外链拦截 */
function bootstrap(frameId: string, minHeight: number): string {
  return `<script>(function(){
var ID=${JSON.stringify(frameId)};var MIN=${minHeight};
function post(t,d){try{var m={__lz:'artifact',id:ID,type:t};if(d)for(var k in d)m[k]=d[k];parent.postMessage(m,'*')}catch(e){}}
window.__lzPost=post;
var last=0,raf=0;
function measure(){raf=0;var b=document.body,de=document.documentElement;if(!b)return;
var r=b.getBoundingClientRect();var cs=getComputedStyle(b);var h=Math.ceil(r.bottom+(parseFloat(cs.marginBottom)||0)+(window.scrollY||0));
if(de.scrollHeight>window.innerHeight+1)h=Math.max(h,de.scrollHeight);
if(h<200&&document.querySelector('canvas,[style*="fixed"],[style*="absolute"]'))h=Math.max(h,420);
h=Math.max(h,MIN);if(Math.abs(h-last)>1){last=h;post('height',{height:h})}}
function schedule(){if(!raf)raf=requestAnimationFrame(measure)}
window.__lzMeasure=schedule;
window.addEventListener('load',schedule);window.addEventListener('resize',schedule);
document.addEventListener('DOMContentLoaded',function(){schedule();try{var ro=new ResizeObserver(schedule);ro.observe(document.body);ro.observe(document.documentElement)}catch(e){}
try{new MutationObserver(schedule).observe(document.body,{childList:true,subtree:true,attributes:true})}catch(e){}});
var n=0,iv=setInterval(function(){schedule();if(++n>10)clearInterval(iv)},500);
window.addEventListener('error',function(e){post('error',{message:String(e.message||e.error||'脚本错误')})});
window.addEventListener('unhandledrejection',function(e){post('error',{message:'未处理的 Promise 异常：'+String(e.reason&&e.reason.message||e.reason)})});
document.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[href]');if(!a)return;var href=a.getAttribute('href')||'';
if(/^https?:/i.test(href)){e.preventDefault();post('open',{url:a.href})}},true);
})();</script>`
}

const BASE_STYLE = (dark: boolean) => `<style>
:root{color-scheme:${dark ? 'dark' : 'light'}}
html,body{margin:0;padding:0}
body{font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue","Microsoft YaHei",sans-serif;font-size:14px;line-height:1.6;color:${dark ? '#e5e5e5' : '#18181b'};background:${dark ? '#1f1f22' : '#ffffff'}}
</style>`

/** 普通 HTML：完整文档则把引导脚本插到 <head> 最前面；片段则包一层 */
function htmlDoc(o: SandboxDocOptions): string {
  const boot = bootstrap(o.frameId, 120)
  const src = o.source
  if (/<html[\s>]/i.test(src) || /<!doctype/i.test(src)) {
    if (/<head[^>]*>/i.test(src)) return src.replace(/<head[^>]*>/i, (m) => `${m}${boot}`)
    return src.replace(/<html[^>]*>/i, (m) => `${m}<head>${boot}</head>`)
  }
  return `<!doctype html><html><head><meta charset="utf-8">${boot}${BASE_STYLE(!!o.dark)}<style>body{padding:12px}</style></head><body>${src}</body></html>`
}

function svgDoc(o: SandboxDocOptions): string {
  return `<!doctype html><html><head><meta charset="utf-8">${bootstrap(o.frameId, 60)}${BASE_STYLE(!!o.dark)}
<style>body{display:flex;justify-content:center;padding:12px}svg{max-width:100%;height:auto}</style></head><body>${o.source}</body></html>`
}

/** vega-lite：在沙箱里通过 CDN 加载 vega-embed（需要联网） */
function vegaDoc(o: SandboxDocOptions): string {
  const spec = escapeScript(JSON.stringify(o.source))
  return `<!doctype html><html><head><meta charset="utf-8">${bootstrap(o.frameId, 120)}${BASE_STYLE(!!o.dark)}
<script src="https://cdn.jsdelivr.net/npm/vega@5"></script>
<script src="https://cdn.jsdelivr.net/npm/vega-lite@5"></script>
<script src="https://cdn.jsdelivr.net/npm/vega-embed@6"></script>
<style>body{padding:8px}#vis{width:100%}</style></head><body><div id="vis"></div>
<script>(function(){var spec;try{spec=JSON.parse(${spec})}catch(e){spec=${spec}}
if(typeof spec==='string'){try{spec=JSON.parse(spec)}catch(e){}}
if(!window.vegaEmbed){window.__lzPost('error',{message:'无法加载 vega-embed（需要联网）'});return}
if(spec&&!spec.width)spec.width='container';
vegaEmbed('#vis',spec,{actions:false,theme:${o.dark ? "'dark'" : 'undefined'}}).then(function(){window.__lzMeasure()}).catch(function(e){window.__lzPost('error',{message:String(e&&e.message||e)})});})();</script>
</body></html>`
}

/* ------------------------------------------------------------------ */
/* React                                                               */
/* ------------------------------------------------------------------ */

let runtimePromise: Promise<string> | null = null

/** 懒加载内置的 React 运行时（CJS 源码 → 沙箱内的简易 require） */
function loadReactRuntime(): Promise<string> {
  if (!runtimePromise) {
    runtimePromise = import('./reactRuntime').then((m) => m.buildReactRuntimeScript()).catch((e) => {
      runtimePromise = null
      throw e
    })
  }
  return runtimePromise
}

/** 沙箱内执行 React artifact 的脚本 */
function reactRunner(o: SandboxDocOptions, transformed: string | null, transformError: string | null): string {
  const net = !!o.allowNetwork
  return `<script>(async function(){
var post=window.__lzPost;var React=window.React,ReactDOM=window.ReactDOM;var NET=${net};
var rootEl=document.getElementById('root');
function showError(msg){rootEl.innerHTML='';var d=document.createElement('pre');d.className='lz-err';d.textContent=msg;rootEl.appendChild(d);post('error',{message:msg});window.__lzMeasure()}
var rewriteModules=(${escapeScript(rewriteModules.toString())});
var RAW=${escapeScript(JSON.stringify(o.source))};
var TRANSFORMED=${transformed === null ? 'null' : escapeScript(JSON.stringify(transformed))};
var TERR=${JSON.stringify(transformError)};
function loadScript(src){return new Promise(function(res,rej){var s=document.createElement('script');s.src=src;s.onload=res;s.onerror=function(){rej(new Error('加载失败：'+src))};document.head.appendChild(s)})}
async function babel(){if(!window.Babel)await loadScript('https://unpkg.com/@babel/standalone@7/babel.min.js');
return window.Babel.transform(RAW,{filename:'artifact.tsx',presets:[['react',{pragma:'__h',pragmaFrag:'__Frag'}],['typescript',{isTSX:true,allExtensions:true}]]}).code}
// 模块：内置 react；联网时其它包走 esm.sh（通过 import map 共享同一个 React）；离线时用占位组件
var h=React.createElement;
var jsxRt={jsx:function(t,p,k){return h(t,Object.assign({},p,k!==undefined?{key:k}:{}))},jsxs:function(t,p,k){return h(t,Object.assign({},p,k!==undefined?{key:k}:{}))},Fragment:React.Fragment};
var BUILTIN={'react':React,'react-dom':ReactDOM,'react-dom/client':ReactDOM,'react/jsx-runtime':jsxRt,'react/jsx-dev-runtime':Object.assign({jsxDEV:jsxRt.jsx},jsxRt)};
var stubbed=[];
function makeStub(m){var icon=/lucide|icon/i.test(m);var cache={};
function comp(name){if(cache[name])return cache[name];var C=function(p){p=p||{};if(icon){var sz=p.size||24;return h('svg',{width:sz,height:sz,viewBox:'0 0 24 24',fill:'none',stroke:p.color||'currentColor',strokeWidth:p.strokeWidth||2,className:p.className,style:p.style},h('rect',{x:4,y:4,width:16,height:16,rx:4}))}
return h('div',{className:p.className,style:p.style,onClick:p.onClick},p.children)};C.displayName=name;cache[name]=C;return C}
return new Proxy({},{get:function(t,k){if(k==='__esModule')return true;if(typeof k!=='string'||k==='then')return undefined;return comp(k)}})}
var shimReady=false;
function setupImportMap(){if(shimReady)return;shimReady=true;
function mod(obj,name){var keys=Object.keys(obj).filter(function(k){return /^[A-Za-z_$][\\w$]*$/.test(k)&&k!=='default'});
var src='const M=window.__lzMods['+JSON.stringify(name)+'];export default (M.default!==undefined?M.default:M);'+(keys.length?'export const {'+keys.join(',')+'}=M;':'');
return URL.createObjectURL(new Blob([src],{type:'text/javascript'}))}
window.__lzMods=BUILTIN;var imports={};Object.keys(BUILTIN).forEach(function(k){imports[k]=mod(BUILTIN[k],k)});
var s=document.createElement('script');s.type='importmap';s.textContent=JSON.stringify({imports:imports});document.head.appendChild(s)}
async function loadMods(list){var out={};for(var i=0;i<list.length;i++){var m=list[i];
if(BUILTIN[m]){out[m]=BUILTIN[m];continue}
if(NET&&!/^[.@]\\//.test(m)&&!/^\\./.test(m)){try{setupImportMap();out[m]=await import('https://esm.sh/'+m+'?external=react,react-dom');continue}catch(e){}}
stubbed.push(m);out[m]=makeStub(m)}
if(stubbed.length)post('notice',{message:(NET?'以下依赖无法加载，已用占位组件替代：':'离线运行，以下依赖已用占位组件替代：')+stubbed.join('、')});return out}
function __default(m){return m&&m.default!==undefined?m.default:m}
async function compile(code){var r=rewriteModules(code);var mods=await loadMods(r.mods);
var cands=r.candidates.slice();if(cands.indexOf('App')>=0){cands.splice(cands.indexOf('App'),1);cands.push('App')}
var pick=cands.map(function(c){return 'typeof '+c+"!=='undefined'?"+c+':'}).join('')+'undefined';
var body='"use strict";var useState=React.useState,useEffect=React.useEffect,useRef=React.useRef,useMemo=React.useMemo,useCallback=React.useCallback,useReducer=React.useReducer,useContext=React.useContext,useLayoutEffect=React.useLayoutEffect,createContext=React.createContext,Fragment=React.Fragment,useId=React.useId;\\nvar __exports={};{\\n'+r.code+'\\n;__exports.__auto=('+pick+');}\\nreturn __exports;';
var fn=new Function('React','ReactDOM','__h','__Frag','__mod','__default',body);
return fn(React,ReactDOM,h,React.Fragment,function(m){return mods[m]},__default)}
var code=TRANSFORMED,exp=null,lastErr=TERR;
try{if(code===null)throw new SyntaxError(TERR||'JSX 转换失败');exp=await compile(code)}
catch(e){lastErr=String(e&&e.message||e);if(NET){try{code=await babel();exp=await compile(code)}catch(e2){lastErr=lastErr+'\\n'+String(e2&&e2.message||e2)}}}
if(!exp){showError('无法运行此 React 组件：\\n'+lastErr+(NET?'':'\\n（离线模式不支持 TypeScript 语法；开启联网后会使用 Babel 编译）'));return}
var Comp=exp.default||exp.__auto;
if(typeof Comp!=='function'&&!(Comp&&Comp.$$typeof)){showError('没有找到要渲染的组件（需要 export default）');return}
class Boundary extends React.Component{constructor(p){super(p);this.state={err:null}}static getDerivedStateFromError(e){return{err:e}}
componentDidCatch(e){post('error',{message:String(e&&e.message||e)})}
render(){return this.state.err?h('pre',{className:'lz-err'},'渲染出错：'+String(this.state.err&&this.state.err.message||this.state.err)):h(Comp)}}
ReactDOM.createRoot(rootEl).render(h(Boundary));setTimeout(window.__lzMeasure,50);
})();</script>`
}

async function reactDoc(o: SandboxDocOptions): Promise<string> {
  const runtime = await loadReactRuntime()
  let transformed: string | null = null
  let err: string | null = null
  try {
    transformed = transformJsx(o.source)
  } catch (e) {
    err = e instanceof Error ? e.message : String(e)
  }
  const tailwind = o.allowNetwork ? '<script src="https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4"></script>' : ''
  return `<!doctype html><html><head><meta charset="utf-8">${bootstrap(o.frameId, 120)}${BASE_STYLE(!!o.dark)}
<style>#root{padding:12px}.lz-err{color:#dc2626;background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:10px 12px;white-space:pre-wrap;font:12px/1.6 ui-monospace,Menlo,monospace;margin:0}</style>
${tailwind}<script>${runtime}</script></head><body><div id="root"></div>${reactRunner(o, transformed, err)}</body></html>`
}

/** 生成 srcdoc */
export async function buildSandboxDoc(o: SandboxDocOptions): Promise<string> {
  switch (o.type) {
    case 'html':
      return htmlDoc(o)
    case 'svg':
      return svgDoc(o)
    case 'vega-lite':
      return vegaDoc(o)
    case 'react':
      return reactDoc(o)
  }
}

/** 「在浏览器打开」用的独立 HTML（不含荔枝Pro的引导脚本以外的东西） */
export async function buildStandaloneHtml(type: SandboxType, source: string, title?: string): Promise<string> {
  const doc = await buildSandboxDoc({ frameId: 'standalone', type, source, allowNetwork: true })
  if (title && !/<title>/i.test(doc)) return doc.replace(/<head>/i, `<head><title>${title.replace(/</g, '&lt;')}</title>`)
  return doc
}
