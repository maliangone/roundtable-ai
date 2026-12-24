import { describe, expect, test } from "bun:test";
import { extractReadableText, isBlockedHost, validateFetchUrl } from "../search/fetch.ts";
import { decodeDdgUrl, parseDdgHtml } from "../search/ddg.ts";

describe("SSRF guards", () => {
  test("blocks localhost, loopback, and private IP ranges", () => {
    expect(isBlockedHost("localhost")).toBe(true);
    expect(isBlockedHost("sub.localhost")).toBe(true);
    expect(isBlockedHost("127.0.0.1")).toBe(true);
    expect(isBlockedHost("10.0.0.5")).toBe(true);
    expect(isBlockedHost("172.16.1.1")).toBe(true);
    expect(isBlockedHost("192.168.1.10")).toBe(true);
    expect(isBlockedHost("169.254.169.254")).toBe(true);
    expect(isBlockedHost("::1")).toBe(true);
    expect(isBlockedHost("::ffff:127.0.0.1")).toBe(true);
    expect(isBlockedHost("metadata.google.internal")).toBe(true);
  });

  test("allows normal public hosts", () => {
    expect(isBlockedHost("example.com")).toBe(false);
    expect(isBlockedHost("github.com")).toBe(false);
    expect(isBlockedHost("1.1.1.1")).toBe(false);
  });

  test("validateFetchUrl rejects non-http protocols and local addresses", () => {
    expect(() => validateFetchUrl("file:///etc/passwd")).toThrow();
    expect(() => validateFetchUrl("http://127.0.0.1:3847/api/providers")).toThrow();
    expect(validateFetchUrl("https://example.com/docs").hostname).toBe("example.com");
  });
});

describe("HTML extraction", () => {
  test("strips scripts, styles, nav and extracts title & readable text", () => {
    const html = `
      <html>
        <head><title>Bun &amp; Hono</title><style>.x{color:red}</style></head>
        <body>
          <nav>Menu</nav>
          <script>alert(1)</script>
          <h1>Hello World</h1>
          <p>Fast runtime &lt;3</p>
          <footer>Copyright</footer>
        </body>
      </html>
    `;
    const { title, text } = extractReadableText(html);
    expect(title).toBe("Bun & Hono");
    expect(text).toContain("Hello World");
    expect(text).toContain("Fast runtime <3");
    expect(text).not.toContain("alert(1)");
    expect(text).not.toContain("Menu");
    expect(text).not.toContain("Copyright");
  });
});

describe("DuckDuckGo HTML parser", () => {
  test("decodes uddg redirect links and extracts title/snippet", () => {
    const url = decodeDdgUrl("//duckduckgo.com/l/?uddg=https%3A%2F%2Fbun.sh%2Fdocs&rut=abc");
    expect(url).toBe("https://bun.sh/docs");

    const sampleHtml = `
      <div class="result results_links results_links_deep web-result">
        <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fbun.sh%2Fdocs">Bun <b>Docs</b></a>
        <a class="result__snippet">Bun is a fast all-in-one JavaScript runtime.</a>
      </div>
      <div class="result results_links results_links_deep web-result">
        <a rel="nofollow" class="result__a" href="https://hono.dev/">Hono Framework</a>
        <div class="result__snippet">Fast web framework built on Web Standards.</div>
      </div>
    `;
    const items = parseDdgHtml(sampleHtml, 5);
    expect(items.length).toBe(2);
    expect(items[0]).toEqual({
      title: "Bun Docs",
      url: "https://bun.sh/docs",
      snippet: "Bun is a fast all-in-one JavaScript runtime.",
    });
    expect(items[1].url).toBe("https://hono.dev/");
  });
});
