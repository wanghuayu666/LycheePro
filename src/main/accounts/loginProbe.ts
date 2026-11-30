/**
 * 页面登录探针：生成在账号页面 MAIN world 执行的脚本（webContents.executeJavaScript）。
 * 移植自参考工程 content.js 的 LOGIN_PROBE。只判断「是否已登录」并读出账号标识，
 * 不读取、不回传任何 token。纯逻辑，可单测。
 */
import type { Platform } from '@shared/types'

const PROBE_BODY = String.raw`
  async function fetchJson(url, init) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 6000);
    try {
      const r = await fetch(url, Object.assign({ credentials: "include", cache: "no-store" }, init || {}, { signal: ctl.signal }));
      let j = null;
      try { j = await r.json(); } catch (_) {}
      return { status: r.status, ok: r.ok, json: j };
    } finally { clearTimeout(t); }
  }
  function q(sel) { try { return document.querySelector(sel); } catch (_) { return null; } }
  function emailIn(s) { const m = /[\w.+-]+@[\w-]+(\.[\w-]+)+/.exec(String(s || "")); return m ? m[0] : ""; }
  const path = location.pathname;
  try {
    if (platform === "chatgpt") {
      if (/^\/auth\//.test(path)) return { loggedIn: false, reason: "login_page" };
      const r = await fetchJson("/api/auth/session");
      if (r.ok && r.json && r.json.user) return { loggedIn: true, identity: r.json.user.email || r.json.user.name || "" };
      if (r.ok || r.status === 401 || r.status === 403) return { loggedIn: false, reason: "no_session" };
      return { loggedIn: null, reason: "http_" + r.status };
    }
    if (platform === "claude") {
      if (/^\/(login|signup|magic-link)/.test(path)) return { loggedIn: false, reason: "login_page" };
      const r = await fetchJson("/api/account");
      if (r.ok && r.json) {
        const j = r.json;
        return { loggedIn: true, identity: j.email_address || (j.account && j.account.email_address) || j.full_name || "" };
      }
      if (r.status === 401 || r.status === 403) return { loggedIn: false, reason: "http_" + r.status };
      return { loggedIn: null, reason: "http_" + r.status };
    }
    if (platform === "gemini") {
      const acct = q('a[href*="accounts.google.com/SignOutOptions"]') || q('a[aria-label*="@"]') || q('[data-email]');
      if (acct) return { loggedIn: true, identity: emailIn(acct.getAttribute("aria-label")) || acct.getAttribute("data-email") || "" };
      if (q('a[href*="accounts.google.com/ServiceLogin"]') || q('a[href*="accounts.google.com/v3/signin"]') || q('a[href*="/signin"]')) {
        return { loggedIn: false, reason: "sign_in_link" };
      }
      return { loggedIn: null, reason: "no_dom_signal" };
    }
    if (platform === "grok") {
      if (/^\/(sign-in|sign-up|signin|login)/.test(path)) return { loggedIn: false, reason: "login_page" };
      if (q('a[href*="accounts.x.ai/sign-in"]') || q('a[href^="/sign-in"]') || q('a[href*="/sign-in?"]')) return { loggedIn: false, reason: "sign_in_link" };
      return { loggedIn: null, reason: "no_dom_signal" };
    }
    if (platform === "deepseek") {
      if (/^\/(sign_in|sign_up|login)/.test(path)) return { loggedIn: false, reason: "login_page" };
      let raw = null;
      try { raw = localStorage.getItem("userToken"); } catch (_) {}
      if (!raw) return { loggedIn: false, reason: "no_user_token" };
      let token = raw;
      try { const p = JSON.parse(raw); token = (p && (p.value || p.token)) || raw; } catch (_) {}
      if (!token || token === "null") return { loggedIn: false, reason: "empty_user_token" };
      const r = await fetchJson("/api/v0/users/current", { headers: { Authorization: "Bearer " + token } });
      const j = r.json || {};
      if (j.code === 0) {
        const u = (j.data && (j.data.biz_data || j.data)) || {};
        return { loggedIn: true, identity: u.email || u.mobile_number || (u.id_profile && u.id_profile.name) || "" };
      }
      if (j.code === 40002 || j.code === 40003) return { loggedIn: false, reason: "code_" + j.code };
      return { loggedIn: true, reason: "token_present" };
    }
  } catch (e) {
    return { loggedIn: null, reason: String((e && e.message) || e) };
  }
  return { loggedIn: null, reason: "unsupported" };
`

/** 生成探针脚本：表达式求值为 Promise<LoginProbeResult> */
export function buildLoginProbeScript(platform: Platform): string {
  return `(async (platform) => {${PROBE_BODY}})(${JSON.stringify(platform)})`
}
