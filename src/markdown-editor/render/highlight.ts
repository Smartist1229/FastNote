/**
 * 第三方渲染能力的懒加载层：highlight.js / KaTeX / Mermaid。
 *
 * 三个依赖都只在真正需要时才 import，因此：
 * - 纯文本用户不会为图表、公式付出首屏体积；
 * - 任一依赖缺失（例如从 npm 提取后没装可选依赖）只降级为纯文本/源码，不抛错。
 *
 * 代码高亮额外做了「按 语言+内容 缓存 + 按行切分并补齐跨行 span」，
 * 后者是行号显示的前提：highlight.js 的输出会把多个 token 包在同一个 span 里，
 * 直接按 \n 切会得到残缺标签。
 */

/** highlight.js 实例类型（type-only，不产生运行时依赖） */
type Hljs = typeof import("highlight.js/lib/common").default;

let highlighter: Promise<Hljs | null> | null = null;

/** 懒加载 highlight.js；失败返回 null */
export const loadHighlighter = (): Promise<Hljs | null> => {
  if (!highlighter) {
    highlighter = import("highlight.js/lib/common")
      .then((mod) => mod.default)
      .catch(() => null);
  }
  return highlighter;
};

const escapeHtml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** 高亮结果缓存：编辑时同一段代码会被频繁重渲染，命中率很高 */
const cache = new Map<string, string>();
const CACHE_LIMIT = 400;

const remember = (key: string, value: string): string => {
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(key, value);
  return value;
};

/** 高亮一段代码，返回可直接 innerHTML 的字符串；失败时返回转义后的纯文本 */
export const highlightCode = async (code: string, lang: string, enabled: boolean): Promise<string> => {
  if (!enabled) return escapeHtml(code);
  const key = `${lang}\u0000${code}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;

  const hljs = await loadHighlighter();
  if (!hljs) return remember(key, escapeHtml(code));

  try {
    if (lang && hljs.getLanguage(lang)) {
      return remember(key, hljs.highlight(code, { language: lang, ignoreIllegals: true }).value);
    }
    if (!lang) {
      // 无语言标记：不猜（auto 检测对短代码误判率太高），保持纯文本
      return remember(key, escapeHtml(code));
    }
    return remember(key, escapeHtml(code));
  } catch {
    return remember(key, escapeHtml(code));
  }
};

const VOID_TAGS = new Set(["br", "hr", "img", "input", "meta", "link", "source", "wbr", "col"]);

/**
 * 把高亮后的 HTML 按行切开，并为每一行补齐跨行的开始/结束标签。
 * 行号槽与代码行需要一一对应，直接 split("\n") 会破坏嵌套 span。
 */
export const splitHighlightedLines = (html: string): string[] => {
  const rawLines = html.split("\n");
  const lines: string[] = [];
  let open: string[] = [];

  const tagRe = /<(\/)?([a-zA-Z][\w:-]*)[^>]*?(\/?)>/g;

  for (const raw of rawLines) {
    const stack = [...open];
    tagRe.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = tagRe.exec(raw))) {
      const [, closing, name, selfClosing] = match;
      if (closing) {
        const index = stack.lastIndexOf(name);
        if (index >= 0) stack.length = index;
      } else if (!selfClosing && !VOID_TAGS.has(name.toLowerCase())) {
        stack.push(name);
      }
    }
    const prefix = open.map((name) => `<${name}>`).join("");
    const suffix = [...stack].reverse().map((name) => `</${name}>`).join("");
    lines.push(prefix + raw + suffix);
    open = stack;
  }

  return lines;
};

/* ---------------- KaTeX ---------------- */

type Katex = typeof import("katex").default;

let katexModule: Promise<Katex | null> | null = null;

const loadKatex = (): Promise<Katex | null> => {
  if (!katexModule) {
    katexModule = Promise.all([import("katex"), import("katex/dist/katex.min.css")])
      .then(([mod]) => mod.default)
      .catch(() => null);
  }
  return katexModule;
};

/** 渲染公式：返回 HTML；KaTeX 不可用时返回 null */
export const renderMath = async (
  code: string,
  displayMode: boolean,
): Promise<{ html: string; error: string } | null> => {
  const katex = await loadKatex();
  if (!katex) return null;
  try {
    return {
      html: katex.renderToString(code, {
        displayMode,
        throwOnError: true,
        output: "html",
        strict: false,
        trust: false,
      }),
      error: "",
    };
  } catch (error) {
    return { html: "", error: error instanceof Error ? error.message : String(error) };
  }
};

/* ---------------- Mermaid ---------------- */

type Mermaid = typeof import("mermaid").default;

let mermaidModule: Promise<Mermaid | null> | null = null;

const loadMermaid = (): Promise<Mermaid | null> => {
  if (!mermaidModule) {
    mermaidModule = import("mermaid")
      .then((mod) => mod.default)
      .catch(() => null);
  }
  return mermaidModule;
};

let mermaidSeq = 0;

/**
 * 把 mermaid 产出的 SVG 挂进容器。
 *
 * 图不只是几何：节点填充、label 的 nowrap / 字号 / 居中对齐、箭头 marker 颜色，
 * 全在 SVG 自带的那段 `<style>` 里，另外还有一堆写在元素 `style` 属性上。
 * 而生产构建的 WebView 带的是「带 nonce 的 CSP」—— Tauri 在编译期给入口 HTML 的内联
 * `<style>` 注入了 nonce，按 CSP3 的规定，同一条 style-src 里一旦出现 nonce，
 * 'unsafe-inline' 就被忽略；于是 `innerHTML` 塞进去的、没有 nonce 的 `<style>` 和
 * style 属性整段失效。表现就是打包版里节点变黑、label 溢出色块、箭头错位，
 * dev 走 vite server 不过这道处理所以看不出问题。
 *
 * 两条绕法都走 CSSOM（CSP 只拦「解析 HTML 时的 inline」，不拦脚本设样式）：
 * - `<style>` 转成 Constructable Stylesheet 注入 document，规则以 `#mde-mermaid-N`
 *   开头，不会污染别处；与插件宿主注入 CSS 是同一套办法；
 * - style 属性的值在解析阶段只是被「忽略」，仍在 DOM 上，用 `style.cssText` 重新套一遍
 *   就生效（`setAttribute("style", …)` 不行，那个照样被拦 —— 实测过）。
 * 两者都不可用时回退到原样插入，交给浏览器。
 */
const applyInlineStyles = (root: Element): void => {
  const apply = (el: Element) => {
    const css = el.getAttribute("style");
    if (!css) return;
    try {
      (el as HTMLElement | SVGElement).style.cssText = css;
    } catch {
      /* 个别元素（如 foreignObject 里的 SVG 节点）拿不到 style，忽略 */
    }
  };
  apply(root);
  for (const el of root.querySelectorAll("[style]")) apply(el);
};

export const mountMermaidSvg = (host: HTMLElement, svg: string): (() => void) => {
  const template = document.createElement("template");
  template.innerHTML = svg;
  const root = template.content.firstElementChild;
  if (!root) {
    host.innerHTML = svg;
    return () => {
      host.innerHTML = "";
    };
  }

  applyInlineStyles(root);

  const styles = Array.from(root.querySelectorAll("style"));
  let sheet: CSSStyleSheet | null = null;
  if (styles.length > 0 && typeof CSSStyleSheet === "function" && "adoptedStyleSheets" in document) {
    try {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(styles.map((el) => el.textContent ?? "").join("\n"));
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      for (const el of styles) el.remove();
    } catch {
      sheet = null;
    }
  }

  host.replaceChildren(root);

  return () => {
    host.replaceChildren();
    if (sheet) {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((item) => item !== sheet);
    }
  };
};

/**
 * 从元素实际生效的 `--mde-*` 变量推导 mermaid 的 themeVariables。
 *
 * 整份主题色（明暗、强调色、用户自定义配色）都写在 `.mde-root` 的 CSS 变量上，
 * 所以 `auto` 模式不该再另起一套色板：直接读计算样式，图就和正文同色系，
 * 换主题时跟着一起变。读不到（还没挂进文档）时退回 mermaid 的浅色默认值。
 */
export const mermaidThemeVariables = (host: Element | null): Record<string, string> => {
  const style = host ? getComputedStyle(host) : null;
  const read = (name: string, fallback: string) => style?.getPropertyValue(name).trim() || fallback;

  const bg = read("--mde-preview-bg", "#ffffff");
  const text = read("--mde-text-body", "#334155");
  const accent = read("--mde-accent", "#6366f1");
  const accentSoft = read("--mde-accent-soft", "#eef2ff");
  const border = read("--mde-border", "#e5e9f0");
  // 图的底色取「面板色」，与 svg 自己的背景一致（见 styles.css）
  const panel = read("--mde-quote-bg", bg);
  /*
   * 连线 / 箭头：mermaid 默认拿边框色画线，`--mde-border-strong` 是一档几乎白灰的线，
   * 缩到正文尺寸就看不见了。这里基本用强调色（掺一点正文色压亮），既跟主题走又清楚。
   */
  const line = `color-mix(in srgb, ${accent} 85%, ${text})`;

  return {
    background: panel,
    fontFamily: read("--mde-preview-font-family", "inherit"),
    fontSize: "14px",
    primaryColor: accentSoft,
    primaryTextColor: text,
    primaryBorderColor: accent,
    secondaryColor: panel,
    tertiaryColor: bg,
    lineColor: line,
    textColor: text,
    mainBkg: accentSoft,
    nodeBorder: accent,
    nodeTextColor: text,
    clusterBkg: panel,
    clusterBorder: border,
    titleColor: text,
    // 连线标签盖在线上，露出来的应该是图自己的底色，否则会在面板上挖一块白色
    edgeLabelBackground: panel,
    noteBkgColor: accentSoft,
    noteTextColor: text,
    noteBorderColor: accent,
    activationBkgColor: accentSoft,
    activationBorderColor: accent,
    sequenceNumberColor: bg,
    attributeBackgroundColorOdd: bg,
    attributeBackgroundColorEven: panel,
  };
};

/**
 * 渲染 Mermaid 图：返回 SVG 字符串；失败返回 null 由调用方回退到源码。
 *
 * `theme` 传 `"auto"` 表示跟随主题：用 mermaid 的 base 主题 + `variables`（见
 * `mermaidThemeVariables`）把配色改写成本组件的主题色。
 */
export const renderMermaid = async (
  code: string,
  theme: string,
  variables?: Record<string, string>,
): Promise<string | null> => {
  const mermaid = await loadMermaid();
  if (!mermaid) return null;
  try {
    /*
     * 每次都 initialize：`auto` 的 variables 随主题变（明暗、强调色、自定义配色），
     * 只按主题名缓存会让换肤后的图仍停在旧配色上。initialize 只是写一份全局配置，代价很小。
     */
    mermaid.initialize({
      startOnLoad: false,
      suppressErrorRendering: true,
      theme: (theme === "auto" ? "base" : theme) as never,
      securityLevel: "loose",
      fontFamily: "inherit",
      ...(theme === "auto" && variables ? { themeVariables: variables as never } : {}),
    });
    const id = `mde-mermaid-${++mermaidSeq}`;
    const { svg } = await mermaid.render(id, code);
    return svg;
  } catch {
    return null;
  }
};

export { escapeHtml };
