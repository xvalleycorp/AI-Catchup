// Outbound-request guard for the reader. The agent runs on a machine inside a private network and fetches
// URLs that come from public feeds, so a story link (or a redirect from one) must never reach loopback,
// the LAN, a tailnet or a cloud metadata address. No dependencies.

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const BLOCKED_SUFFIXES = [".local", ".localhost", ".internal", ".lan", ".home", ".home.arpa", ".corp", ".intranet", ".ts.net"];

/** True for an IPv4 address that is not publicly routable. */
export function isPrivateV4(ip) {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 || // this-network, private, loopback, multicast + reserved
    (a === 100 && b >= 64 && b <= 127) || // CGNAT, also Tailscale
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) || // 192.0.0.0/24 and 192.0.2.0/24
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51) || (a === 203 && b === 0) // documentation ranges
  );
}

/** True for an IPv6 address that is not publicly routable. */
export function isPrivateV6(ip) {
  const s = ip.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (s === "::" || s === "::1") return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s) ?? /^64:ff9b::(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (mapped) return isPrivateV4(mapped[1]);
  if (/^::ffff:/.test(s)) return true; // hex form of a mapped address: refuse rather than decode
  const first = parseInt(s.split(":")[0] || "0", 16);
  return (
    (first & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (first & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (first & 0xff00) === 0xff00 || // multicast
    first === 0x2001 && /^2001:0?db8:/.test(s) || // documentation
    first === 0 // ::/16, includes deprecated IPv4-compatible
  );
}

export function isPrivateAddress(ip) {
  const v = isIP(ip.replace(/^\[|\]$/g, ""));
  if (v === 4) return isPrivateV4(ip);
  if (v === 6) return isPrivateV6(ip);
  return true;
}

/**
 * Throws unless `raw` is an http(s) URL on a default port whose host resolves only to public addresses.
 * `resolve` is injectable for tests. Returns the parsed URL.
 */
export async function assertPublicUrl(raw, resolve = (host) => lookup(host, { all: true, verbatim: true })) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error("URL không hợp lệ");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error(`Không đọc giao thức ${u.protocol}`);
  if (u.username || u.password) throw new Error("URL chứa thông tin đăng nhập");
  if (u.port && u.port !== "80" && u.port !== "443") throw new Error(`Không đọc cổng ${u.port}`);
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new Error("Địa chỉ nội bộ bị chặn");
    return u;
  }
  if (!host.includes(".") || host === "localhost" || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) throw new Error("Tên máy nội bộ bị chặn");
  let addrs;
  try {
    addrs = await resolve(host);
  } catch {
    throw new Error(`Không phân giải được ${host}`);
  }
  if (!addrs?.length || addrs.some((a) => isPrivateAddress(a.address))) throw new Error("Tên miền trỏ về địa chỉ nội bộ bị chặn");
  return u;
}

const MAX_REDIRECTS = 4;
const SENSITIVE = /^(authorization|cookie|proxy-authorization)$/i;

/**
 * fetch() that validates the URL and every redirect hop, and drops credentials when a redirect leaves the
 * original host. A hostname is resolved once here and again by fetch, so this narrows DNS rebinding but does
 * not close it: keep local services bound to loopback with their own auth as well.
 */
export async function guardedFetch(url, init = {}, { fetcher = fetch, resolve } = {}) {
  let current = (await assertPublicUrl(url, resolve)).href;
  let headers = { ...(init.headers ?? {}) };
  const firstHost = new URL(current).host;
  for (let hop = 0; ; hop++) {
    const res = await fetcher(current, { ...init, headers, redirect: "manual" });
    if (res.status < 300 || res.status >= 400 || !res.headers.get("location")) return res;
    await res.body?.cancel();
    if (hop >= MAX_REDIRECTS) throw new Error("Quá nhiều lần chuyển hướng");
    const next = await assertPublicUrl(new URL(res.headers.get("location"), current).href, resolve);
    if (next.host !== firstHost) headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !SENSITIVE.test(k)));
    current = next.href;
  }
}
