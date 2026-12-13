import React from "react";
import { createRoot, type Root } from "react-dom/client";
import Markdown from "react-native-markdown-display";
import { afterEach, expect, it } from "vitest";
import { createMarkdownMathRules } from "./index";
import { createAssistantMarkdownParser } from "@/utils/assistant-markdown-parser";
import { applyRootUiFont } from "@/appearance/apply-root-font.web";
import { createMarkdownStyles } from "@/styles/markdown-styles";
import { darkTheme } from "@/styles/theme";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  root?.unmount();
  root = null;
  host?.remove();
  host = null;
  document.getElementById("paseo-ui-font")?.remove();
  document.documentElement.style.removeProperty("--paseo-ui-font");
  document.documentElement.style.removeProperty("--paseo-ui-font-size");
  document.documentElement.style.removeProperty("--paseo-sidebar-font-size");
});

const assistantParser = createAssistantMarkdownParser();
const mathRules = createMarkdownMathRules();
const markdownStyles = createMarkdownStyles(darkTheme);

it("在真实浏览器中渲染行内与块级 KaTeX 公式，且不被全局 UI 字体强覆盖", async () => {
  host = document.createElement("div");
  host.id = "root";
  host.style.width = "640px";
  document.body.appendChild(host);
  root = createRoot(host);

  const sample = [
    "原题要求证明：",
    "\\[",
    "u(x)=-\\beta e^{-\\rho x}+\\gamma",
    "\\]",
    "与绝对风险规避系数恒等于 \\(\\rho\\) 互为充要条件，价格从 $5 到 $10 保持普通文本。",
    "",
    "\\[",
    "c_f(q)=2q+\\frac12q^2",
    "\\]",
    "",
    "安全测试：\\(\\href{javascript:alert(1)}{click}\\) 与半截公式 \\(\\frac{1}{\\)。",
  ].join("\n");

  root.render(
    <Markdown markdownit={assistantParser} rules={mathRules} style={markdownStyles}>
      {sample}
    </Markdown>,
  );

  await expect.poll(() => host?.querySelectorAll('[data-pmath="block"]').length).toBe(2);
  expect(host.querySelectorAll('[data-pmath="inline"]').length).toBe(3);

  // 普通金额不被误判为公式，仍作为正文文本出现
  expect(host.textContent).toContain("价格从 $5 到 $10 保持普通文本。");

  // 验证 KaTeX 生成了真正的分式与上下标结构，且禁用危险 javascript: 链接
  expect(host.querySelector(".mfrac")).not.toBeNull();
  expect(host.querySelector(".msupsub")).not.toBeNull();
  expect(host.querySelector('a[href^="javascript:"]')).toBeNull();

  // 应用全局 UI 字体后，公式内部仍保留 KaTeX 字体与上下标字号层级
  applyRootUiFont("Arial", 16);

  const katexRoot = host.querySelector<HTMLElement>('[data-pmath="block"] .katex');
  const scriptNode = host.querySelector<HTMLElement>('[data-pmath="block"] .msupsub .sizing');
  expect(katexRoot).not.toBeNull();
  expect(scriptNode).not.toBeNull();
  expect(getComputedStyle(katexRoot!).fontFamily).toContain("KaTeX_Main");
  expect(parseFloat(getComputedStyle(scriptNode!).fontSize)).toBeLessThan(
    parseFloat(getComputedStyle(katexRoot!).fontSize),
  );

  // 验证 KaTeX 离线字体资源可直接从 /katex-fonts 正常加载
  const fontResponse = await fetch("/katex-fonts/KaTeX_Main-Regular.woff2");
  expect(fontResponse.ok).toBe(true);
});

it("超宽块级公式在容器内横向滚动，不撑破外层宽度", async () => {
  host = document.createElement("div");
  host.id = "root";
  host.style.width = "260px";
  document.body.appendChild(host);
  root = createRoot(host);

  const wideEquation = [
    "\\[",
    "a_1+a_2+a_3+a_4+a_5+a_6+a_7+a_8+a_9+a_{10}+a_{11}+a_{12}+a_{13}+a_{14}=\\sum_{k=1}^{14} a_k",
    "\\]",
  ].join("\n");

  root.render(
    <Markdown markdownit={assistantParser} rules={mathRules} style={markdownStyles}>
      {wideEquation}
    </Markdown>,
  );

  await expect.poll(() => host?.querySelector('[data-pmath="block"]')).not.toBeNull();
  const block = host.querySelector<HTMLElement>('[data-pmath="block"]')!;
  expect(block.clientWidth).toBeLessThanOrEqual(260);
  expect(block.scrollWidth).toBeGreaterThan(block.clientWidth);
});
