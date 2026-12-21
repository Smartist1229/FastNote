import { describe, expect, it } from "vitest";
import { parseAssistantText } from "./parse";
import { stripTaggedBlocks } from "./text";
import { streamStartsWithThinking } from "./thinking";

describe("AI 协议标签归一化", () => {
  it("各家推理标签别名都归到 thinking，正文不露标签", () => {
    for (const [open, close] of [["<reasoning>", "</reasoning>"], ["<|think|>", "<|/think|>"], ["<analysis>", "</analysis>"], ["<THOUGHT>", "</THOUGHT>"], ["< thinking >", "</ thinking >"], ["<antml:thinking>", "</antml:thinking>"], ["<thought_process>", "</thought_process>"]]) {
      const parsed = parseAssistantText(`${open}先想一下${close}\n这是回答`);
      expect(parsed.thinking).toBe("先想一下");
      expect(parsed.reply).toBe("这是回答");
    }
  });

  it("工具标签别名（含连接符/属性）也归到 tool_calls", () => {
    const parsed = parseAssistantText(`<thinking>查一下</thinking>\n<tool-call name="x">[{"name":"searchNotes","args":{"query":"a"}}]</tool-call>`);
    expect(parsed.thinkingDisplay).toContain("searchNotes");
    expect(parsed.toolCalls).toEqual([{ name: "searchNotes", args: { query: "a" } }]);
    expect(parsed.reply).toBe("");
  });

  it("未闭合的别名推理块被拦截，不进入正文", () => {
    const parsed = parseAssistantText("开头<reasoning>想到一半被截断");
    expect(parsed.thinking).toBe("想到一半被截断");
    expect(parsed.reply).toBe("");
    expect(parsed.truncated).toBe(true);
  });

  it("孤立闭合标签与 <|...|> 控制 token 不露出", () => {
    expect(parseAssistantText("</reasoning>正文<|endoftext|>").reply).toBe("正文");
    expect(stripTaggedBlocks("a<|channel|>b")).toBe("ab");
  });

  it("普通 HTML/XML 标签保持原样", () => {
    expect(parseAssistantText("<div>hi</div>").reply).toBe("<div>hi</div>");
  });

  it("通道式 token：analysis 进思考区，不残留 analysis 字样", () => {
    const raw = "<|start|>assistant<|channel|>analysis<|message|>先分析一下<|end|><|start|>assistant<|channel|>final<|message|>最终回答<|return|>";
    const parsed = parseAssistantText(raw);
    expect(parsed.thinking).toBe("先分析一下");
    expect(parsed.reply).toBe("最终回答");
    expect(parsed.reply).not.toContain("analysis");
  });

  it("通道式 token 未闭合/缺 message 也按思考处理", () => {
    const parsed = parseAssistantText("<|channel|>analysis<|message|>想到一半");
    expect(parsed.thinking).toBe("想到一半");
    expect(parsed.reply).toBe("");
    expect(parsed.truncated).toBe(true);
  });

  it("流式开头判断认别名标签", () => {
    expect(streamStartsWithThinking("<reasoning>")).toBe(true);
    expect(streamStartsWithThinking("  正文")).toBe(false);
  });
});
