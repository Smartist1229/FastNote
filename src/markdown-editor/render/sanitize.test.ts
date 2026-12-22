// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { sanitizeHtml } from "./sanitize";

describe("sanitizeHtml", () => {
  it("删除脚本、样式与外嵌框架", () => {
    const html = sanitizeHtml(
      '<p>正文</p><script>alert(1)</script><style>body{}</style><iframe src="https://a"></iframe>',
    );
    expect(html).toContain("<p>正文</p>");
    expect(html).not.toMatch(/script|style|iframe/i);
  });

  it("去掉事件属性与脚本协议，实体混淆同样拦下", () => {
    const html = sanitizeHtml('<a href="javascript&#58;alert(1)" onclick="steal()">点我</a>');
    expect(html).toContain("点我");
    expect(html).not.toMatch(/onclick|javascript/i);
    expect(html).not.toContain("href");
  });

  it("保留安全链接并补 noopener", () => {
    const html = sanitizeHtml('<a href="https://example.com">链接</a>');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("未知标签拆壳保留文字", () => {
    expect(sanitizeHtml("<unknown-tag>保留的文字</unknown-tag>")).toBe("保留的文字");
  });

  it("内联图片只放行位图数据", () => {
    const svg = sanitizeHtml('<img src="data:image/svg+xml;base64,PHN2Zz4=">');
    expect(svg).not.toContain("src");
    const png = sanitizeHtml('<img src="data:image/png;base64,iVBORw0KGgo=">');
    expect(png).toContain("data:image/png");
  });

  it("危险样式整条丢弃，普通样式保留", () => {
    const safe = sanitizeHtml('<span style="color: red">文字</span>');
    expect(safe).toContain('style="color: red"');
    const unsafe = sanitizeHtml('<span style="background: url(javascript:alert(1))">文字</span>');
    expect(unsafe).not.toContain("style");
  });

  it("CSS 转义绕过与覆盖界面的定位属性都会被过滤", () => {
    const escaped = sanitizeHtml('<span style="background:u\\72l(https://evil.test/x.png)">文字</span>');
    expect(escaped).not.toMatch(/background-image|url|evil/i);
    const overlay = sanitizeHtml(
      '<span style="position: fixed; inset: 0; z-index: 9999; color: red">文字</span>',
    );
    expect(overlay).not.toMatch(/position|inset|z-index/i);
    expect(overlay).toContain("color: red");
  });

  it("保留表格结构属性", () => {
    const html = sanitizeHtml('<table><tr><td colspan="2">单元格</td></tr></table>');
    expect(html).toContain('<td colspan="2">单元格</td>');
  });

  it("没有 DOM 时退回正则过滤", () => {
    const original = globalThis.DOMParser;
    vi.stubGlobal("DOMParser", undefined);
    try {
      const html = sanitizeHtml('<p onclick="x()">文字</p><script>alert(1)</script>');
      expect(html).toContain("<p>文字</p>");
      expect(html).not.toMatch(/onclick|script/i);
    } finally {
      vi.stubGlobal("DOMParser", original);
    }
  });
});
