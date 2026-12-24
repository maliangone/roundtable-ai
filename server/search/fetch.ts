import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";

const MAX_BODY_BYTES = 512 * 1024;
const MAX_TEXT_CHARS = 8000;
const FETCH_TIMEOUT_MS = 10000;

function parseHexIpv4Mapped(host: string): string | null {
  const m = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (!m) return null;
  const hi = Number.parseInt(m[1], 16);
  const lo = Number.parseInt(m[2], 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isBlockedHost(rawHostname: string): boolean {
  const host = rawHostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "metadata.google.internal" ||
    host === "0.0.0.0"
  ) {
    return true;
  }

  const ipVersion = isIP(host);
  if (ipVersion === 4) {
    const parts = host.split(".").map((n) => Number.parseInt(n, 10));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }

  if (ipVersion === 6) {
    const h = host.toLowerCase();
    if (h === "::" || h === "::1" || h === "0:0:0:0:0:0:0:0" || h === "0:0:0:0:0:0:0:1") {
      return true;
    }
    if (h.startsWith("::ffff:")) {
      const rest = h.slice("::ffff:".length);
      if (isIP(rest) === 4) return isBlockedHost(rest);
      const dotted = parseHexIpv4Mapped(h);
      if (dotted) return isBlockedHost(dotted);
      return true;
    }
    if (/^fe[89ab][0-9a-f]?:/i.test(h)) return true;
    if (/^f[cd][0-9a-f]{2}:/i.test(h) || /^ff[0-9a-f]{2}:/i.test(h)) return true;
    if (h.startsWith("64:ff9b:") || h.startsWith("2001:db8:") || h.startsWith("100::")) return true;
    return false;
  }

  return false;
}

export function validateFetchUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`无效的 URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`仅支持 http/https 协议，不支持: ${parsed.protocol}`);
  }
  if (isBlockedHost(parsed.hostname)) {
    throw new Error(`出于安全限制，禁止访问内网或本地地址: ${parsed.hostname}`);
  }
  return parsed;
}

export interface ResolvedFetchTarget {
  url: URL;
  address: string;
  family: 4 | 6;
}

export async function validateAndResolveUrl(
  rawUrl: string,
  signal?: AbortSignal
): Promise<ResolvedFetchTarget> {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error("已取消");
  }
  const parsed = validateFetchUrl(rawUrl);
  const literalHost = parsed.hostname.replace(/^\[|\]$/g, "");
  const ipVer = isIP(literalHost);
  if (ipVer === 4 || ipVer === 6) {
    return { url: parsed, address: literalHost, family: ipVer };
  }

  let addrs: Array<{ address: string; family: number }>;
  try {
    addrs = await lookup(parsed.hostname, { all: true });
  } catch {
    throw new Error(`DNS 解析失败: ${parsed.hostname}`);
  }
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error("已取消");
  }
  if (addrs.length === 0) {
    throw new Error(`无法解析主机名: ${parsed.hostname}`);
  }
  for (const rec of addrs) {
    if (isBlockedHost(rec.address)) {
      throw new Error(`出于安全限制，域名 ${parsed.hostname} 解析到了内网或保留地址`);
    }
  }
  const chosen = addrs[0];
  return {
    url: parsed,
    address: chosen.address,
    family: chosen.family === 6 ? 6 : 4,
  };
}

function safeCodePoint(code: number): string {
  if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) {
    return "\uFFFD";
  }
  return String.fromCodePoint(code);
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, num) => safeCodePoint(Number.parseInt(num, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeCodePoint(Number.parseInt(hex, 16)));
}

export function extractReadableText(html: string): { title: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/\s+/g, " ").trim()) : "";

  let cleaned = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
    .replace(/<footer[\s\S]*?<\/footer>/gi, " ")
    .replace(/<header[\s\S]*?<\/header>/gi, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/blockquote)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");

  cleaned = decodeHtmlEntities(cleaned);
  const lines = cleaned
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .filter((l) => l.length > 0);

  let text = lines.join("\n");
  if (text.length > MAX_TEXT_CHARS) {
    text = text.slice(0, MAX_TEXT_CHARS) + "\n...(内容已截断)";
  }
  return { title, text };
}

interface PinnedResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  bodyText: string;
}

function pinnedHttpGet(target: ResolvedFetchTarget, signal: AbortSignal): Promise<PinnedResponse> {
  return new Promise((resolve, reject) => {
    const isHttps = target.url.protocol === "https:";
    const mod = isHttps ? https : http;
    const port = target.url.port ? Number(target.url.port) : isHttps ? 443 : 80;
    const path = `${target.url.pathname}${target.url.search}`;

    // Pin socket connection strictly to the pre-validated IP address while keeping hostname/SNI for TLS (High #7)
    const req = mod.request(
      {
        hostname: target.url.hostname,
        port,
        path,
        method: "GET",
        signal,
        servername: isHttps ? target.url.hostname : undefined,
        lookup: (_hostname, opts, cb) => {
          const all = typeof opts === "object" && opts !== null && "all" in opts && opts.all;
          if (all) {
            cb(null, [{ address: target.address, family: target.family }] as unknown as string, target.family);
          } else {
            cb(null, target.address, target.family);
          }
        },
        headers: {
          Host: target.url.host,
          "User-Agent": "Mozilla/5.0 (compatible; AIForumBot/1.0; +http://localhost)",
          Accept: "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5",
          "Accept-Encoding": "identity",
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          const buf = Buffer.concat(chunks);
          const sliced = buf.length > MAX_BODY_BYTES ? buf.subarray(0, MAX_BODY_BYTES) : buf;
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            bodyText: sliced.toString("utf8"),
          });
        };
        res.on("data", (chunk: Buffer) => {
          total += chunk.byteLength;
          chunks.push(chunk);
          if (total >= MAX_BODY_BYTES) {
            res.destroy();
            finish();
          }
        });
        res.on("end", finish);
        res.on("close", finish);
        res.on("error", (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
      }
    );
    req.on("error", reject);
    req.end();
  });
}

export async function fetchWebpage(
  rawUrl: string,
  signal?: AbortSignal
): Promise<{ url: string; title: string; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("抓取网页超时")), FETCH_TIMEOUT_MS);
  const onAbort = () => controller.abort(signal?.reason ?? new Error("已取消"));
  if (signal?.aborted) {
    clearTimeout(timer);
    throw signal.reason instanceof Error ? signal.reason : new Error("已取消");
  }
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    let target = await validateAndResolveUrl(rawUrl, controller.signal);
    let res: PinnedResponse | null = null;

    for (let redirects = 0; redirects < 4; redirects++) {
      res = await pinnedHttpGet(target, controller.signal);
      if (res.statusCode >= 300 && res.statusCode < 400) {
        const location = res.headers.location;
        if (!location) break;
        target = await validateAndResolveUrl(new URL(location, target.url).toString(), controller.signal);
        continue;
      }
      break;
    }

    if (!res) throw new Error("未能获取到响应");
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new Error(`HTTP ${res.statusCode}`);
    }

    const contentType = String(res.headers["content-type"] ?? "").toLowerCase();
    if (contentType.includes("text/plain") || contentType.includes("application/json")) {
      return {
        url: target.url.toString(),
        title: target.url.hostname,
        text: res.bodyText.slice(0, MAX_TEXT_CHARS),
      };
    }

    const extracted = extractReadableText(res.bodyText);
    return {
      url: target.url.toString(),
      title: extracted.title || target.url.hostname,
      text: extracted.text,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}
