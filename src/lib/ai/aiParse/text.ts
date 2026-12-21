/**
 * 文本后处理纯函数：剥离协议标签、清洗会话标题、格式化错误、校验「声称已完成」。
 *
 * 与 parse.ts 的分工：parse 把一次输出拆成结构化字段；本文件负责展示前清洗与最终事实校验。
 * 供 AIChatPanel 及标题/摘要等旁路调用；所有函数都不抛异常，空输入按各自的空值语义处理。
 */

import type { ToolTrace } from "@/interface/ai/aiOutput";
import { errorText } from "@/lib/app/errorText";

/* ---------- 标签归一化 ---------- */

/**
 * 各家模型常用的推理/工具标签别名（去掉 `-` `_` 并小写后比较）。
 * 有的模型或中转服务写 ``、`<reasoning>`、`<analysis>`，不归一化就会直接露进正文。
 */
const THINKING_TAG_NAMES = new Set([
  "thinking", "think", "thought", "thoughts", "reasoning", "analysis",
  "reflection", "selfreflection", "deepthink", "deepthinking", "innerthought", "innerthoughts",
  "thoughtprocess", "thinkingprocess", "reasoningprocess", "analysisprocess", "scratchpad", "monologue",
]);
const TOOL_TAG_NAMES = new Set([
  "toolcall", "toolcalls", "functioncall", "functioncalls", "tooluse", "tooluses", "toolinvoke", "functioninvoke",
]);

/**
 * 归一化标签别名 → 协议标准写法：推理类 → `<thinking>`，工具类 → `<tool_calls>`。
 *
 * 兼容标签名两侧空白、属性与自闭合写法；大小写不敏感；非协议标签原样保留。
 * 统一在 `stripTaggedBlocks` 入口做，标题清洗等直接调用方也受益。
 */
const mapAliasTag = (match: string, slash: string, rawName: string): string => {
  const key = rawName.toLowerCase().split(":").pop()!.replace(/[-_]/g, "");
  if (THINKING_TAG_NAMES.has(key)) return slash ? "</thinking>" : "<thinking>";
  if (TOOL_TAG_NAMES.has(key)) return slash ? "</tool_calls>" : "<tool_calls>";
  return match;
};

/** 通道式输出（gpt-oss harmony 形态）里属于推理的 channel 名 */
const THINK_CHANNELS = new Set(["analysis", "thought", "reasoning", "thinking"]);
const HARMONY_CHANNEL_HEADER_RE = /<\|channel\|>([^<]*)<\|message\|>/g;
const HARMONY_CHANNEL_END_RE = /<\|(?:end|return|start|channel)\|>/;

/**
 * 把 `<|channel|>analysis<|message|>…<|end|>` 这类通道 token 转成标准协议：
 * 推理 channel → `<thinking>…</thinking>`，final 等其余 channel 只保留正文。
 * 不处理的话，控制 token 被剥掉后会残留一个孤零零的 `analysis` 词。
 */
const normalizeChannelTokens = (text: string): string => {
  if (!/<\|channel\|>/.test(text)) return text;
  const out: string[] = [];
  let pos = 0;
  let match: RegExpExecArray | null;
  HARMONY_CHANNEL_HEADER_RE.lastIndex = 0;
  while ((match = HARMONY_CHANNEL_HEADER_RE.exec(text)) !== null) {
    out.push(text.slice(pos, match.index));
    const channel = (match[1].trim().split(/\s+/)[0] || "").toLowerCase();
    const contentStart = HARMONY_CHANNEL_HEADER_RE.lastIndex;
    const rest = text.slice(contentStart);
    const endMatch = HARMONY_CHANNEL_END_RE.exec(rest);
    const contentEnd = endMatch ? endMatch.index : rest.length;
    const content = rest.slice(0, contentEnd);
    const closed = contentEnd < rest.length;
    out.push(
      THINK_CHANNELS.has(channel)
        ? (closed ? `<thinking>${content}</thinking>` : `<thinking>${content}`)
        : content,
    );
    pos = contentStart + contentEnd;
    HARMONY_CHANNEL_HEADER_RE.lastIndex = pos;
  }
  out.push(text.slice(pos));
  // 缺 <|message|> 的畸形写法：<|channel|>analysis 直接当思考开标签
  return out
    .join("")
    .replace(/<\|channel\|>\s*(?:analysis|thought|reasoning|thinking)\b/gi, "<thinking>")
    .replace(/<\|channel\|>\s*final\b/gi, "");
};

export const normalizeAiTags = (text: string): string =>
  normalizeChannelTokens(text || "")
    .replace(
      /<\s*(\/?)\s*([A-Za-z][A-Za-z0-9_:-]*)(?:\s[^<>]*?)?\s*\/?\s*>/g,
      (match, slash: string, rawName: string) => mapAliasTag(match, slash, rawName),
    )
    // 特殊 token 形态：`<|think|>`、`<|reasoning|>` 等也算别名（其余控制 token 之后统一删）
    .replace(
      /<\|\s*(\/?)\s*([A-Za-z][A-Za-z0-9_:-]*)\s*\|>/g,
      (match, slash: string, rawName: string) => mapAliasTag(match, slash, rawName),
    );

/* ---------- 标签剥离 ---------- */

/** 模型特殊控制 token（`<|endoftext|>` 等）：不应出现在气泡正文里 */
const stripControlTokens = (text: string): string =>
  text
    // <|start|>assistant 这类「起始 token + 角色名」整段去掉，否则会残留 assistant 一词
    .replace(/<\|start\|>\s*(?:assistant|user|system|tool)\b/gi, "")
    .replace(/<\|[^<>\n]{1,48}\|>/g, "");

/**
 * 剥离标准 `<thinking>` / `<tool_calls>` 块，顺序即容错策略：
 *   0. 先把别名标签归一化，并去掉 `<|...|>` 控制 token；
 *   1. 再删完整块；
 *   2. 再删从开标签到结尾的未闭合片段（被输出上限截断时）；
 *   3. 最后删孤立的闭合标签（漏写开标签时会剩下）。
 */
export const stripTaggedBlocks = (text: string): string =>
  stripControlTokens(normalizeAiTags(text))
    .replace(/<thinking>[\s\S]*?<\/thinking>/g, "")
    .replace(/<tool_calls>[\s\S]*?<\/tool_calls>/g, "")
    .replace(/<thinking>[\s\S]*/g, "")
    .replace(/<tool_calls>[\s\S]*/g, "")
    // 漏写开标签时会留下孤立的闭合标签
    .replace(/<\/?thinking>/g, "")
    .replace(/<\/?tool_calls>/g, "");

/** 供界面侧复用的别名（标题生成、摘要清洗），行为与 stripTaggedBlocks 相同 */
export const stripAiTags = stripTaggedBlocks;

/** 取第一个非空行（逐行 trim），超过 max 字截断并加省略号；用于思考折叠态预览 */
export const firstLine = (text: string, max = 90): string => {
  const line = text.split("\n").map(s => s.trim()).find(Boolean) || "";
  return line.length > max ? `${line.slice(0, max)}…` : line;
};

/**
 * 把 Tauri 的 reject 值转成可读文案：null/undefined → 「未知错误」，
 * 字符串原样返回，Error 取 message，其余对象尝试 JSON.stringify。
 * Tauri 命令的 Err(String) 会以字符串 reject，因此字符串分支是常见路径。
 */
/**
 * 错误文案：统一走 `lib/app/errorText`。
 *
 * 这里不再自己写 `instanceof Error` 的取值逻辑——那份副本不会翻译，
 * 英文界面下会把 Rust 抛回的中文原样显示出来。
 */
export const formatError = (error: unknown): string => errorText(error);

/* ---------- 会话标题清洗 ---------- */

/**
 * 清洗模型返回的会话标题；无效时返回空串（调用方据此保留「新对话」并允许重试）。
 *
 * 步骤：剥协议标签 → 去残余标签 → 去 markdown 记号/引号书名号 → 去「标题:」前缀 →
 * 取第一行 → 去尾部标点 → 仍含 thinking/reasoning/尖括号则判为无效。
 * 最长 12 字；空串与无效值都表示「不要写库」。
 */
export const cleanSessionTitle = (raw: string): string => {
  const text = stripTaggedBlocks(raw || "")
    .replace(/<[^>]*>/g, "")                    // 其它残留标签
    .replace(/^#+\s*/, "")                      // markdown 标题记号
    .replace(/[*#`_~]/g, "")
    .replace(/["'「」『』《》【】]/g, "")
    .replace(/^\s*(?:标题|title)\s*[:：]\s*/i, "")
    .split("\n").map(s => s.trim()).filter(Boolean)[0] || "";
  const title = text.replace(/[。！？!?，,、：:；;.\s]+$/g, "").trim();
  // 仍然夹带 "thinking / reasoning" 字样的一律判为无效，宁可保持"新对话"
  if (!title || /thinking|reasoning|<|>/i.test(title)) return "";
  return title.slice(0, 12);
};

/* ---------- 事实校验 ---------- */

/**
 * 抹掉「引用内容」，只留模型对自己动作的陈述，供事实校验使用。
 * 依次去掉围栏代码块、行内代码、引用行、中日文书名/引号、最多 200 字的英文双引号片段。
 * 目的：总结或翻译笔记时，笔记原文里的「已移动到读书分组」不能被当成模型的动作。
 * 局限：不处理嵌套引号；超长的英文引号段落可能残留（正则限长以避免回溯失控）。
 */
export const stripQuotedText = (text: string): string =>
  (text || "")
    .replace(/```[\s\S]*?```/g, " ")      // 代码块
    .replace(/`[^`\n]*`/g, " ")            // 行内代码
    .replace(/^[ \t]*>.*$/gm, " ")         // 引用行
    .replace(/「[^」]*」/g, " ")
    .replace(/『[^』]*』/g, " ")
    .replace(/《[^》]*》/g, " ")
    .replace(/“[^”]*”/g, " ")
    .replace(/"[^"\n]{0,200}"/g, " ")
    .replace(/‘[^’]*’/g, " ");

/** 声称前缀：「已/已经/成功」后可接「为/把/将 + 它/其/这条笔记…」 */
const CLAIM_PREFIX = "(?:已|已经|成功)\\s*(?:为[你您]|把|将)?\\s*(?:它|其|这条笔记|该笔记|这条分组|该分组)?\\s*";
/** 把动词表拼成完整规则（不加 ^，允许出现在句中） */
const claimRe = (verbs: string) => new RegExp(`${CLAIM_PREFIX}(?:${verbs})`);

/**
 * 「声称已完成的动作」→「必须真实执行过的工具」。label 用于最终提示。
 *
 * - tools 语义是「任一成功即视为已执行」；
 * - 匹配范围必须限定在 stripQuotedText 之后，否则笔记原文里的句子会被误判；
 * - 「移入回收站」归入删除，移动规则用 (?!回收站) 排除，
 *   否则删完笔记会误报「没有执行移动笔记」。
 */
const ACTION_CLAIM_RULES: { label: string; re: RegExp; tools: string[] }[] = [
  { label: "打开笔记", re: claimRe("打开"), tools: ["selectNote"] },
  { label: "创建笔记/分组", re: claimRe("创建|新建|添加"), tools: ["createNote", "createNotes", "createCategory"] },
  // 口语说法同样常见：「已改好 / 已改完 / 已改动」
  { label: "修改笔记/分组", re: claimRe("修改|更新|改成|改为|重命名|改名|改好|改完|改动|调整"), tools: ["updateNote", "updateCurrentNote", "renameCategory"] },
  { label: "删除笔记/分组", re: claimRe("删除|移除|清空|移入回收站"), tools: ["deleteNote", "deleteCategory", "deleteFromTrash", "emptyTrash"] },
  // (?!回收站)：移入回收站属于删除，不算移动
  { label: "移动笔记", re: claimRe("移动|移到|移至|移入(?!回收站)"), tools: ["moveNote"] },
  { label: "还原笔记", re: claimRe("还原"), tools: ["restoreNote"] },
  { label: "追加内容", re: claimRe("追加"), tools: ["appendToNote"] },
];

/** 正文里是否出现「已完成某操作」的声称（先抹掉引用内容）；调用方据此触发一次重来 */
export const hasActionClaim = (reply: string): boolean => {
  const clean = stripQuotedText(reply);
  return ACTION_CLAIM_RULES.some(rule => rule.re.test(clean));
};

/**
 * 组装最终正文并做事实校验。
 * 1. carriedContent（调工具前已写给用户的正文）非空且未被 finalReply 包含时前置拼接，
 *    避免工具轮里展示过的内容凭空消失，也避免重复；
 * 2. 只把 ok === true 的工具计入「已执行」；
 * 3. 有声称但对应工具都没成功 → 末尾追加引用块提示，列出未验证的动作。
 * 只加标注、不改原文。纯函数，便于单独推演与测试。
 */
export const buildFinalContent = (
  finalReply: string,
  carriedContent: string,
  tools: ToolTrace[],
  t: (source: string, params?: Record<string, string | number>) => string = (source) => source,
): string => {
  const carried = carriedContent.trim();
  const base = carried && !finalReply.includes(carried) ? `${carried}\n\n${finalReply}` : finalReply;
  const ranTools = new Set(tools.filter(t => t.ok).map(t => t.name));
  // 同样只在"去掉引用内容"后的文本上判断，避免把笔记原文当成模型的动作
  const claimText = stripQuotedText(base);
  const unverified = ACTION_CLAIM_RULES.filter(rule => rule.re.test(claimText) && !rule.tools.some(t => ranTools.has(t)));
  if (unverified.length === 0) return base;
  return `${base}\n\n> ⚠️ ${t("提示：本次回答里并没有实际执行「{actions}」，上面的相关表述未经工具结果确认，请以左侧笔记列表的实际状态为准。", { actions: unverified.map(r => t(r.label)).join(" / ") })}`;
};
