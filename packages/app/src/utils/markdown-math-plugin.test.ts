import { describe, expect, it } from "vitest";
import { createAssistantMarkdownParser } from "@/utils/assistant-markdown-parser";
import { createMarkdownParser } from "@/utils/markdown-parser";
import { splitHtmlishMarkdown } from "@/components/markdown/html-ish";
import { formatLatexForNativeText } from "@/components/markdown/math/math-text-fallback";

function collectTokens(
  parser: ReturnType<typeof createMarkdownParser>,
  markdown: string,
): Array<{ type: string; content: string; markup: string }> {
  const flat: Array<{ type: string; content: string; markup: string }> = [];
  for (const token of parser.parse(markdown, {})) {
    if (token.type === "math_block") {
      flat.push({ type: token.type, content: token.content, markup: token.markup });
      continue;
    }
    if (token.type === "inline" && token.children) {
      for (const child of token.children) {
        if (child.type === "math_inline") {
          flat.push({ type: child.type, content: child.content, markup: child.markup });
        }
      }
    }
  }
  return flat;
}

describe("markdownMathPlugin", () => {
  it("解析助手回复中常见的 \\[...\\] 与 \\(...\\) 公式（含紧接正文无空行与反斜杠转义）", () => {
    const parser = createAssistantMarkdownParser();
    const markdown = [
      "原题要求证明：",
      "\\[",
      "u(x)=-\\beta e^{-\\rho x}+\\gamma",
      "\\]",
      "与绝对风险规避系数恒等于 \\(\\rho\\) 互为充要条件。",
      "但遗漏了 \\(\\rho=0\\) 的情况。",
      "建议修正：限定 \\(\\rho>0,\\ \\beta>0\\)，风险中性的线性效用函数另行讨论。",
      "实际上，令",
      "\\[",
      "P(Q)=5-Q,\\qquad",
      "\\tilde c(q)=q+2\\max\\{q-1,0\\}",
      "\\]",
      "且 \\(\\alpha_1=2,\\alpha_2=1\\)，则 \\((q_1,q_2)=(1,1)\\) 既是古诺均衡。",
      "建议补充：均衡点满足 \\(P'(Q)<0\\)。",
      "\\[",
      "0<p<1,\\qquad a>b>0,\\qquad \\varepsilon>0",
      "\\]",
    ].join("\n");

    const mathTokens = collectTokens(parser, markdown);
    expect(mathTokens).toEqual([
      { type: "math_block", content: "u(x)=-\\beta e^{-\\rho x}+\\gamma", markup: "\\[" },
      { type: "math_inline", content: "\\rho", markup: "\\(" },
      { type: "math_inline", content: "\\rho=0", markup: "\\(" },
      { type: "math_inline", content: "\\rho>0,\\ \\beta>0", markup: "\\(" },
      {
        type: "math_block",
        content: "P(Q)=5-Q,\\qquad\n\\tilde c(q)=q+2\\max\\{q-1,0\\}",
        markup: "\\[",
      },
      { type: "math_inline", content: "\\alpha_1=2,\\alpha_2=1", markup: "\\(" },
      { type: "math_inline", content: "(q_1,q_2)=(1,1)", markup: "\\(" },
      { type: "math_inline", content: "P'(Q)<0", markup: "\\(" },
      {
        type: "math_block",
        content: "0<p<1,\\qquad a>b>0,\\qquad \\varepsilon>0",
        markup: "\\[",
      },
    ]);
  });

  it("支持 $$...$$、单行 \\[...\\]、行内 $...$ 与顶级 LaTeX 数学环境", () => {
    const parser = createMarkdownParser({ linkify: true });
    const markdown = [
      "单行块公式：",
      "\\[ c_f(q)=2q+\\frac12q^2 \\]",
      "",
      "$$",
      "E = mc^2",
      "$$",
      "",
      "当$p=0$时，有 $x^2 + y^2 = 1$ 与行内 $$a+b$$。",
      "",
      "\\begin{align*}",
      "f(x) &= x^2 + 1 \\\\",
      "f'(x) &= 2x",
      "\\end{align*}",
    ].join("\n");

    const mathTokens = collectTokens(parser, markdown);
    expect(mathTokens).toEqual([
      { type: "math_block", content: "c_f(q)=2q+\\frac12q^2", markup: "\\[" },
      { type: "math_block", content: "E = mc^2", markup: "$$" },
      { type: "math_inline", content: "p=0", markup: "$" },
      { type: "math_inline", content: "x^2 + y^2 = 1", markup: "$" },
      { type: "math_inline", content: "a+b", markup: "$$" },
      {
        type: "math_block",
        content: "\\begin{align*}\nf(x) &= x^2 + 1 \\\\\nf'(x) &= 2x\n\\end{align*}",
        markup: "\\begin{align*}",
      },
    ]);
  });

  it("同行结束符后还有正文时回退为行内公式，不丢失后续文本", () => {
    const parser = createMarkdownParser({ linkify: false });
    const tokens = parser.parse("\\[x=1\\] 是唯一解。", {});
    const inline = tokens.find((token) => token.type === "inline");
    expect(
      inline?.children?.map((child) => ({ type: child.type, content: child.content })),
    ).toEqual([
      { type: "math_inline", content: "x=1" },
      { type: "text", content: " 是唯一解。" },
    ]);
  });

  it("不误伤金额、环境变量、代码块、行内代码、缩进代码、转义符号和未闭合定界符", () => {
    const parser = createAssistantMarkdownParser();
    const nonMathSamples = [
      "价格从 $5 涨到 $10，区间 $5-$10，成本从$50涨到$100。",
      "请检查 $HOME 和 $PATH 环境变量。",
      "变量名 foo$bar$baz 不应被拆成公式。",
      "空格包围 $ 100 和 200 $ 不应被解析。",
      "转义字符 \\$x\\$、\\\\(x\\\\)、\\\\[x\\\\] 保持原样。",
      "行内代码 `\\(\\rho=0\\)` 与 `$x^2$` 保持原样。",
      "```tex\n\\[\nc_f(q)=2q+\\frac12q^2\n\\]\n```",
      "    \\[\n    indented = 1\n    \\]",
      "\\[ 未闭合括号\n\n后续正常段落不应被吞掉。",
    ];

    for (const sample of nonMathSamples) {
      expect(collectTokens(parser, sample), sample).toEqual([]);
    }
  });

  it("html-ish 预处理保护公式中的不等号，避免把 0<p<1, a>b>0 当成 HTML 标签", () => {
    const source = [
      "题目限定 \\(p<1\\) 且 \\(a>b\\)。",
      "",
      "\\[",
      "0<p<1,\\qquad a>b>0,\\qquad \\varepsilon>0",
      "\\]",
    ].join("\n");

    expect(splitHtmlishMarkdown(source)).toEqual([{ kind: "markdown", text: source }]);
  });

  it("移动端降级格式器把常见 LaTeX 转为清晰可读的 Unicode 文本", () => {
    expect(formatLatexForNativeText("c_f(q)=2q+\\frac12q^2")).toBe("c_f(q)=2q+1/2q²");
    expect(formatLatexForNativeText("\\rho>0,\\ \\beta>0")).toBe("ρ>0, β>0");
    expect(formatLatexForNativeText("\\alpha_1=2,\\alpha_2=1")).toBe("α₁=2,α₂=1");
    expect(formatLatexForNativeText("\\tilde c(q)=q+2\\max\\{q-1,0\\}")).toBe(
      "c\u0303(q)=q+2max{q-1,0}",
    );
  });
});
