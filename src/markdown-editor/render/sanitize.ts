/**
 * Markdown 里内嵌 HTML 的净化。
 *
 * 定位：HTML 是作者自己的富文本，但粘贴来源不明的文档时不能让脚本进入页面。
 * 浏览器环境走 DOMParser 白名单（标签 / 属性 / URL 协议），解析后的实体也会被解码，
 * `javascript&#58;` 这类绕过不了；非浏览器环境（测试、SSR）退回正则过滤。
 *
 * 这是编辑器模块自己的实现，不依赖应用层或插件层。
 */

/** 允许保留的标签：常见排版结构，遇到未知标签只拆壳保留文字 */
const ALLOWED_TAGS = new Set([
  "a", "abbr", "b", "blockquote", "br", "caption", "cite", "code", "col", "colgroup",
  "dd", "del", "details", "div", "dl", "dt", "em", "figcaption", "figure", "h1", "h2",
  "h3", "h4", "h5", "h6", "hr", "i", "img", "ins", "kbd", "li", "mark", "ol", "p", "pre",
  "q", "s", "samp", "small", "span", "strong", "sub", "summary", "sup", "table", "tbody",
  "td", "tfoot", "th", "thead", "time", "tr", "u", "ul", "var",
]);

/** 直接整段删除：留着会执行代码，或加载外部资源 */
const DROPPED_TAGS = new Set([
  "script", "style", "iframe", "object", "embed", "link", "meta", "base", "form",
  "input", "button", "textarea", "select", "option", "template", "noscript", "svg", "math",
]);

/** 各标签允许的属性；通用属性另行允许 */
const TAG_ATTRS: Record<string, Set<string>> = {
  a: new Set(["href", "title"]),
  img: new Set(["src", "alt", "width", "height"]),
  td: new Set(["colspan", "rowspan", "scope", "align"]),
  th: new Set(["colspan", "rowspan", "scope", "align"]),
  col: new Set(["span"]),
  colgroup: new Set(["span"]),
  ol: new Set(["start", "reversed", "type"]),
  li: new Set(["value"]),
  details: new Set(["open"]),
  del: new Set(["cite", "datetime"]),
  ins: new Set(["cite", "datetime"]),
  time: new Set(["datetime"]),
};

const GLOBAL_ATTRS = new Set(["class", "title", "lang", "dir", "style"]);

/**
 * 行内样式白名单：只保留纯排版属性。
 *
 * 不直接删掉 style 是因为笔记里的行内颜色 / 强调还在用；但 `style` 是 CSS 注入面——
 * `position:fixed` 可以盖住整个界面伪造 UI，`background:url(...)` 可以外发请求，
 * 而且只靠正则拦 `url(` 会被 CSS 转义（`u\72l(`）绕过。这里按解析后的属性名逐个过滤，
 * 值再解码转义后复核。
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

/** 样式里出现这些片段就整条丢弃（表达式、脚本协议、外部引用） */
const UNSAFE_STYLE = /expression\s*\(|javascript\s*:|vbscript\s*:|behavior\s*:|-moz-binding|@import|url\s*\(/i;

/** 解开 CSS 反斜杠转义，防止 `u\72l(` 这类写法绕过关键字检查 */
const decodeCssEscapes = (value: string): string =>
  value.replace(/\\([0-9a-fA-F]{1,6}\s?|[\s\S])/g, (_match, seq: string) => {
    const trimmed = seq.trim();
    if (/^[0-9a-fA-F]{1,6}$/.test(trimmed)) {
      const code = parseInt(trimmed, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\uFFFD";
    }
    return seq;
  });

/** 解析 style 属性后只拼回白名单属性；不安全或空的返回空串 */
const sanitizeInlineStyle = (doc: Document, raw: string): string => {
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

const isSafeUrl = (raw: string, attr: string): boolean => {
  // 控制字符与空白可能把 javascript: 拆开，先全部去掉再判断
  const url = raw.trim().replace(/[\u0000-\u0020\u007f]+/g, "").toLowerCase();
  if (!url) return false;
  if (url.startsWith("#")) return true;
  if (url.startsWith("//")) return false;
  if (url.startsWith("/") || url.startsWith("./") || url.startsWith("../")) return true;
  if (url.startsWith("http://") || url.startsWith("https://")) return true;
  if (attr === "href" && url.startsWith("mailto:")) return true;
  // 只放行位图内联数据；SVG 可以内嵌脚本，不放行
  if (attr === "src" && /^data:image\/(png|jpe?g|gif|webp|avif);/i.test(url)) return true;
  return false;
};

const sanitizeDom = (html: string): string => {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  const walk = (node: Element): void => {
    for (const child of [...node.children]) {
      const tag = child.tagName.toLowerCase();
      if (DROPPED_TAGS.has(tag)) {
        child.remove();
        continue;
      }
      walk(child);
      if (!ALLOWED_TAGS.has(tag)) {
        // 未知标签只拆壳：里面的文字与已净化的子节点保留
        child.replaceWith(...child.childNodes);
        continue;
      }
      const allowed = TAG_ATTRS[tag];
      for (const attr of [...child.attributes]) {
        const name = attr.name.toLowerCase();
        const permitted = GLOBAL_ATTRS.has(name) || allowed?.has(name) || name.startsWith("aria-");
        if (!permitted) {
          child.removeAttribute(attr.name);
          continue;
        }
        if ((name === "href" || name === "src") && !isSafeUrl(attr.value, name)) {
          child.removeAttribute(attr.name);
          continue;
        }
      }
      // 新窗口链接一律补 rel，避免拿到 opener
      if (tag === "a" && child.getAttribute("href")?.startsWith("http")) {
        child.setAttribute("rel", "noopener noreferrer");
      }
      if (child.hasAttribute("style")) {
        const safeStyle = sanitizeInlineStyle(doc, child.getAttribute("style") ?? "");
        if (safeStyle) child.setAttribute("style", safeStyle);
        else child.removeAttribute("style");
      }
    }
  };
  walk(doc.body);
  return doc.body.innerHTML;
};

const DANGEROUS_TAGS = ["script", "style", "iframe", "object", "embed", "link", "meta", "base", "form", "template", "noscript", "svg", "math"];

const tagPattern = DANGEROUS_TAGS.join("|");

/** 无 DOM 环境：正则去掉危险标签与属性，保守够用 */
const sanitizeFallback = (html: string): string =>
  html
    .replace(new RegExp(`<\\s*(${tagPattern})\\b[^>]*>[\\s\\S]*?<\\s*\\/\\s*\\1\\s*>`, "gi"), "")
    .replace(new RegExp(`<\\s*\\/?\\s*(${tagPattern})\\b[^>]*>`, "gi"), "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s(srcdoc|formaction|srcset)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\sstyle\s*=\s*("[^"]*"|'[^']*')/gi, (match, value: string) => {
      const safe = decodeCssEscapes(value.slice(1, -1));
      return UNSAFE_STYLE.test(safe) ? "" : match;
    })
    .replace(
      /\s(href|src|xlink:href)\s*=\s*("|')?\s*(?:javascript|vbscript|data:text\/html)[^"'\s>]*("|')?/gi,
      ' $1="#"',
    );

/** 入口：优先 DOM 白名单，没有 DOM 时退回正则过滤 */
export const sanitizeHtml = (html: string): string =>
  typeof DOMParser === "undefined" ? sanitizeFallback(html) : sanitizeDom(html);
