// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { sanitizePluginHtml } from "./sanitize";

describe("sanitizePluginHtml", () => {
  it("移除脚本、事件属性与危险协议", () => {
    const html = sanitizePluginHtml(
      '<div onclick="steal()"><script>alert(1)</script><a href="javascript:alert(1)">x</a></div>',
    );
    expect(html).toContain("<div>");
    expect(html).not.toMatch(/script|onclick|javascript/i);
  });

  it("只保留安全排版样式，覆盖界面或外发请求的样式被丢弃", () => {
    const safe = sanitizePluginHtml('<p style="color: #666; margin: 0 0 8px; font-size: 13px">文字</p>');
    expect(safe).toMatch(/style="[^"]*color:/);
    expect(safe).toContain("margin");
    expect(safe).toContain("font-size: 13px");

    const overlay = sanitizePluginHtml(
      '<div style="position: fixed; inset: 0; z-index: 9999; background: url(https://evil.test/x)">文字</div>',
    );
    expect(overlay).not.toMatch(/position|inset|z-index|background-image|url/i);

    const escaped = sanitizePluginHtml(
      '<div style="background:u\\72l(https://evil.test/x.png)">文字</div>',
    );
    expect(escaped).not.toMatch(/background-image|url|evil/i);
  });
});
