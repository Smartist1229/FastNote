/**
 * 行内 style 属性白名单净化：编辑区 HTML 与插件 HTML 共用同一口径。
 *
 * 只保留纯排版属性；`position` / `inset` / `z-index` / `background-image` 等
 * 能覆盖界面或外发请求的属性丢弃。CSS 反斜杠转义先解码再复核，
 * 防止 `u\72l(` 这类写法绕过关键字检查。
 */
const SAFE_STYLE_PROPS = new Set([
  "color", "background-color",
  "font-family", "font-size", "font-style", "font-variant", "font-weight",
  "line-height", "letter-spacing", "word-spacing",
  "text-align", "text-decoration", "text-decoration-color", "text-decoration-line",
  "text-decoration-style", "text-transform", "white-space", "vertical-align",
  "border", "border-color", "border-style", "border-width", "border-radius",
  "border-top", "border-right", "border-bottom", "border-left",
  "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
  "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
  "list-style-type", "list-style-position", "opacity",
]);

const UNSAFE_STYLE = /expression\s*\(|javascript\s*:|vbscript\s*:|behavior\s*:|-moz-binding|@import|url\s*\(/i;

/** 解开 CSS 反斜杠转义，防止关键字检查被转义序列绕过 */
export const decodeCssEscapes = (value: string): string =>
  value.replace(/\\([0-9a-fA-F]{1,6}\s?|[\s\S])/g, (_match, seq: string) => {
    const trimmed = seq.trim();
    if (/^[0-9a-fA-F]{1,6}$/.test(trimmed)) {
      const code = parseInt(trimmed, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\uFFFD";
    }
    return seq;
  });

export { UNSAFE_STYLE };

/** 解析 style 属性后只拼回白名单属性；不安全或空的返回空串 */
export const sanitizeInlineStyle = (doc: Document, raw: string): string => {
  const probe = doc.createElement("span");
  probe.setAttribute("style", raw);
  const style = probe.style;
  const parts: string[] = [];
  for (let index = 0; index < style.length; index += 1) {
    const prop = style.item(index);
    if (!SAFE_STYLE_PROPS.has(prop)) continue;
    const value = style.getPropertyValue(prop).trim();
    if (!value) continue;
    if (UNSAFE_STYLE.test(value) || UNSAFE_STYLE.test(decodeCssEscapes(value))) continue;
    parts.push(`${prop}: ${value}`);
  }
  return parts.join("; ");
};
