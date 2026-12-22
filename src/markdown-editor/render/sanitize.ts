/**
 * Markdown 里内嵌 HTML 的净化。
 *
 * 定位：HTML 是作者自己的富文本，但粘贴来源不明的文档时不能让脚本进入页面。
 * 浏览器环境走 DOMParser 白名单（标签 / 属性 / URL 协议），解析后的实体也会被解码，
 * `javascript&#58;` 这类绕过不了；非浏览器环境（测试、SSR）退回正则过滤。
 *
 * 这是编辑器模块自己的实现，不依赖应用层或插件层。
 */

import { decodeCssEscapes, sanitizeInlineStyle, UNSAFE_STYLE } from "./sanitizeStyle";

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
