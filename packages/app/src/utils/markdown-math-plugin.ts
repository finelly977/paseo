import type MarkdownIt from "markdown-it";
import type StateBlock from "markdown-it/lib/rules_block/state_block.mjs";
import type StateInline from "markdown-it/lib/rules_inline/state_inline.mjs";

export interface ProtectedMathRange {
  start: number;
  end: number;
}

const DISPLAY_MATH_ENVIRONMENTS = new Set([
  "align",
  "align*",
  "alignat",
  "alignat*",
  "equation",
  "equation*",
  "gather",
  "gather*",
  "multline",
  "multline*",
]);

const BEGIN_ENV_RE = /^\\begin\{([A-Za-z]+\*?)\}/;
const ASCII_ALNUM_RE = /[A-Za-z0-9]/;
const ASCII_DIGIT_RE = /[0-9]/;
const WHITESPACE_RE = /\s/;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function isEscaped(src: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && src.charCodeAt(i) === 0x5c; i -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function findUnescapedDelimiter(
  src: string,
  from: number,
  max: number,
  delimiter: string,
  newlineMode: "none" | "single" | "any",
): number {
  const firstChar = delimiter.charCodeAt(0);
  const length = delimiter.length;
  let cursor = from;

  while (cursor + length <= max) {
    const ch = src.charCodeAt(cursor);
    if (ch === 0x0a) {
      if (newlineMode === "none") return -1;
      if (newlineMode === "single") {
        let nextIdx = cursor + 1;
        if (nextIdx < max && src.charCodeAt(nextIdx) === 0x0d) {
          nextIdx += 1;
        }
        if (nextIdx < max && src.charCodeAt(nextIdx) === 0x0a) {
          return -1;
        }
      }
      cursor += 1;
      continue;
    }
    if (ch === 0x5c) {
      // Check if the delimiter itself begins with `\` (e.g. `\)` or `\]`).
      if (firstChar === 0x5c && src.startsWith(delimiter, cursor)) {
        return cursor;
      }
      // Skip escaped pair (`\\`, `\$`, `\{`, etc.) so `\\)` does not masquerade as `\)`.
      cursor += 2;
      continue;
    }
    if (ch === firstChar && src.startsWith(delimiter, cursor)) {
      return cursor;
    }
    cursor += 1;
  }

  return -1;
}

function findSingleDollarClose(src: string, from: number, max: number): number {
  let cursor = from;

  while (cursor < max) {
    const ch = src.charCodeAt(cursor);
    if (ch === 0x0a || ch === 0x0d || ch === 0x60) {
      // Single-dollar inline math stays on one line and never swallows inline code spans.
      return -1;
    }
    if (ch === 0x5c) {
      cursor += 2;
      continue;
    }
    if (ch === 0x24) {
      // Must not be `$$`.
      if (cursor + 1 < max && src.charCodeAt(cursor + 1) === 0x24) {
        return -1;
      }
      const prevChar = src.charAt(cursor - 1);
      const nextChar = cursor + 1 < max ? src.charAt(cursor + 1) : "";
      if (WHITESPACE_RE.test(prevChar)) {
        // Reject `$foo $` or `$HOME 和 $PATH` where a space precedes the second `$`.
        cursor += 1;
        continue;
      }
      if (nextChar && ASCII_DIGIT_RE.test(nextChar)) {
        // Reject currency ranges like `$5 and $10` or `$5-$10`.
        return -1;
      }
      return cursor;
    }
    cursor += 1;
  }

  return -1;
}

function matchClosingLineDelimiter(
  lineText: string,
  closingDelimiter: "$$" | "\\]",
): { contentBeforeClose: string } | null {
  const trimmedEnd = lineText.trimEnd();
  if (!trimmedEnd.endsWith(closingDelimiter)) {
    return null;
  }
  const closeStart = trimmedEnd.length - closingDelimiter.length;
  if (closingDelimiter === "$$" && isEscaped(trimmedEnd, closeStart)) {
    return null;
  }
  if (closingDelimiter === "\\]" && isEscaped(trimmedEnd, closeStart)) {
    return null;
  }
  return { contentBeforeClose: trimmedEnd.slice(0, closeStart) };
}

function parseDelimitedMathBlock(
  state: StateBlock,
  startLine: number,
  endLine: number,
  silent: boolean,
  openDelimiter: "$$" | "\\[",
  closeDelimiter: "$$" | "\\]",
): boolean {
  const startPos = state.bMarks[startLine] + state.tShift[startLine];
  const lineMax = state.eMarks[startLine];
  const firstLine = state.src.slice(startPos, lineMax);

  if (!firstLine.startsWith(openDelimiter)) {
    return false;
  }

  const afterOpen = firstLine.slice(openDelimiter.length);

  // Single-line display math: `$$ ... $$` or `\[ ... \]` with only optional trailing whitespace.
  const sameLineClose = findUnescapedDelimiter(
    afterOpen,
    0,
    afterOpen.length,
    closeDelimiter,
    "none",
  );
  if (sameLineClose !== -1) {
    const trailing = afterOpen.slice(sameLineClose + closeDelimiter.length);
    if (trailing.trim().length > 0) {
      // Trailing prose exists on the same line; let the inline rule handle it.
      return false;
    }
    const content = afterOpen.slice(0, sameLineClose).trim();
    if (!content) {
      return false;
    }
    if (silent) {
      return true;
    }
    const token = state.push("math_block", "math", 0);
    token.block = true;
    token.markup = openDelimiter;
    token.content = content;
    token.map = [startLine, startLine + 1];
    state.line = startLine + 1;
    return true;
  }

  // Multi-line display math: require a matching closing delimiter on a subsequent line so an
  // unclosed `\[` or `$$` never swallows the rest of a message.
  let nextLine = startLine + 1;
  let closingContent = "";
  let foundClosing = false;

  while (nextLine < endLine) {
    const pos = state.bMarks[nextLine] + state.tShift[nextLine];
    const max = state.eMarks[nextLine];
    if (pos < max && state.sCount[nextLine] < state.blkIndent) {
      break;
    }
    const lineText = state.src.slice(pos, max);
    const match = matchClosingLineDelimiter(lineText, closeDelimiter);
    if (match) {
      closingContent = match.contentBeforeClose;
      foundClosing = true;
      break;
    }
    nextLine += 1;
  }

  if (!foundClosing) {
    return false;
  }

  const middleLines: string[] = [];
  if (afterOpen.trim().length > 0) {
    middleLines.push(afterOpen.trim());
  }
  for (let line = startLine + 1; line < nextLine; line += 1) {
    const lineStart = state.bMarks[line] + Math.min(state.tShift[line], state.blkIndent);
    const lineEnd = state.eMarks[line];
    middleLines.push(state.src.slice(lineStart, lineEnd));
  }
  if (closingContent.trim().length > 0) {
    middleLines.push(closingContent.trim());
  }

  const content = middleLines.join("\n").trim();
  if (!content) {
    return false;
  }

  if (silent) {
    return true;
  }

  const token = state.push("math_block", "math", 0);
  token.block = true;
  token.markup = openDelimiter;
  token.content = content;
  token.map = [startLine, nextLine + 1];
  state.line = nextLine + 1;
  return true;
}

function parseEnvironmentMathBlock(
  state: StateBlock,
  startLine: number,
  endLine: number,
  silent: boolean,
): boolean {
  const startPos = state.bMarks[startLine] + state.tShift[startLine];
  const lineMax = state.eMarks[startLine];
  const firstLine = state.src.slice(startPos, lineMax);
  const openMatch = BEGIN_ENV_RE.exec(firstLine);
  if (!openMatch) {
    return false;
  }
  const envName = openMatch[1];
  if (!envName || !DISPLAY_MATH_ENVIRONMENTS.has(envName)) {
    return false;
  }

  const endMarker = `\\end{${envName}}`;
  const sameLineEnd = firstLine.indexOf(endMarker, openMatch[0].length);
  if (sameLineEnd !== -1) {
    const trailing = firstLine.slice(sameLineEnd + endMarker.length);
    if (trailing.trim().length > 0) {
      return false;
    }
    if (silent) {
      return true;
    }
    const token = state.push("math_block", "math", 0);
    token.block = true;
    token.markup = `\\begin{${envName}}`;
    token.content = firstLine.trim();
    token.map = [startLine, startLine + 1];
    state.line = startLine + 1;
    return true;
  }

  let nextLine = startLine + 1;
  let foundClosing = false;
  while (nextLine < endLine) {
    const pos = state.bMarks[nextLine] + state.tShift[nextLine];
    const max = state.eMarks[nextLine];
    if (pos < max && state.sCount[nextLine] < state.blkIndent) {
      break;
    }
    const lineText = state.src.slice(pos, max).trimEnd();
    if (lineText.endsWith(endMarker)) {
      foundClosing = true;
      break;
    }
    nextLine += 1;
  }

  if (!foundClosing) {
    return false;
  }

  if (silent) {
    return true;
  }

  const lines: string[] = [];
  for (let line = startLine; line <= nextLine; line += 1) {
    const lineStart = state.bMarks[line] + Math.min(state.tShift[line], state.blkIndent);
    const lineEnd = state.eMarks[line];
    lines.push(state.src.slice(lineStart, lineEnd));
  }

  const token = state.push("math_block", "math", 0);
  token.block = true;
  token.markup = `\\begin{${envName}}`;
  token.content = lines.join("\n").trim();
  token.map = [startLine, nextLine + 1];
  state.line = nextLine + 1;
  return true;
}

function mathBlockRule(
  state: StateBlock,
  startLine: number,
  endLine: number,
  silent: boolean,
): boolean {
  if (state.sCount[startLine] - state.blkIndent >= 4) {
    return false;
  }

  const startPos = state.bMarks[startLine] + state.tShift[startLine];
  if (startPos >= state.eMarks[startLine]) {
    return false;
  }

  const firstChar = state.src.charCodeAt(startPos);
  if (firstChar === 0x24 && state.src.charCodeAt(startPos + 1) === 0x24) {
    return parseDelimitedMathBlock(state, startLine, endLine, silent, "$$", "$$");
  }
  if (firstChar === 0x5c) {
    const secondChar = state.src.charCodeAt(startPos + 1);
    if (secondChar === 0x5b) {
      return parseDelimitedMathBlock(state, startLine, endLine, silent, "\\[", "\\]");
    }
    if (secondChar === 0x62) {
      return parseEnvironmentMathBlock(state, startLine, endLine, silent);
    }
  }

  return false;
}

function pushInlineMathToken(
  state: StateInline,
  silent: boolean,
  markup: string,
  content: string,
  nextPos: number,
): boolean {
  if (!silent) {
    const token = state.push("math_inline", "math", 0);
    token.markup = markup;
    token.content = content;
  }
  state.pos = nextPos;
  return true;
}

function matchBackslashInlineMath(state: StateInline, silent: boolean): boolean {
  const { src, pos, posMax } = state;
  if (pos + 1 >= posMax) {
    return false;
  }
  const next = src.charCodeAt(pos + 1);
  if (next !== 0x28 && next !== 0x5b) {
    return false;
  }
  const openMarkup = next === 0x28 ? "\\(" : "\\[";
  const closeMarkup = next === 0x28 ? "\\)" : "\\]";
  const closePos = findUnescapedDelimiter(src, pos + 2, posMax, closeMarkup, "single");
  if (closePos === -1) {
    return false;
  }
  const content = src.slice(pos + 2, closePos).trim();
  return content ? pushInlineMathToken(state, silent, openMarkup, content, closePos + 2) : false;
}

function matchDollarInlineMath(state: StateInline, silent: boolean): boolean {
  const { src, pos, posMax } = state;
  if (pos + 1 >= posMax) {
    return false;
  }

  if (src.charCodeAt(pos + 1) === 0x24) {
    const closePos = findUnescapedDelimiter(src, pos + 2, posMax, "$$", "single");
    if (closePos === -1) {
      return false;
    }
    const content = src.slice(pos + 2, closePos).trim();
    return content ? pushInlineMathToken(state, silent, "$$", content, closePos + 2) : false;
  }

  const prevChar = pos > 0 ? src.charAt(pos - 1) : "";
  const afterOpenChar = src.charAt(pos + 1);
  if (WHITESPACE_RE.test(afterOpenChar) || (prevChar && ASCII_ALNUM_RE.test(prevChar))) {
    return false;
  }

  const closePos = findSingleDollarClose(src, pos + 1, posMax);
  if (closePos === -1) {
    return false;
  }

  const content = src.slice(pos + 1, closePos);
  return content.trim() ? pushInlineMathToken(state, silent, "$", content, closePos + 1) : false;
}

function mathInlineRule(state: StateInline, silent: boolean): boolean {
  const { src, pos, posMax } = state;
  if (pos >= posMax) {
    return false;
  }
  const ch = src.charCodeAt(pos);
  if (ch === 0x5c) {
    return matchBackslashInlineMath(state, silent);
  }
  if (ch === 0x24) {
    return matchDollarInlineMath(state, silent);
  }
  return false;
}

function matchProtectedBackslashMath(source: string, cursor: number): number | null {
  const length = source.length;
  if (cursor + 1 >= length || isEscaped(source, cursor)) {
    return null;
  }
  const next = source.charCodeAt(cursor + 1);
  if (next === 0x28 || next === 0x5b) {
    const closeDelimiter = next === 0x28 ? "\\)" : "\\]";
    const closePos = findUnescapedDelimiter(
      source,
      cursor + 2,
      length,
      closeDelimiter,
      next === 0x5b ? "any" : "single",
    );
    if (closePos !== -1 && source.slice(cursor + 2, closePos).trim().length > 0) {
      return closePos + 2;
    }
    return null;
  }
  if (next !== 0x62) {
    return null;
  }
  const envMatch = BEGIN_ENV_RE.exec(source.slice(cursor));
  const envName = envMatch?.[1];
  if (!envName || !DISPLAY_MATH_ENVIRONMENTS.has(envName)) {
    return null;
  }
  const endMarker = `\\end{${envName}}`;
  const closePos = source.indexOf(endMarker, cursor + envMatch[0].length);
  return closePos !== -1 ? closePos + endMarker.length : null;
}

function matchProtectedDollarMath(source: string, cursor: number): number | null {
  const length = source.length;
  if (cursor + 1 >= length || isEscaped(source, cursor)) {
    return null;
  }
  if (source.charCodeAt(cursor + 1) === 0x24) {
    const closePos = findUnescapedDelimiter(source, cursor + 2, length, "$$", "any");
    if (closePos !== -1 && source.slice(cursor + 2, closePos).trim().length > 0) {
      return closePos + 2;
    }
    return null;
  }
  const prevChar = cursor > 0 ? source.charAt(cursor - 1) : "";
  const afterOpenChar = source.charAt(cursor + 1);
  if (WHITESPACE_RE.test(afterOpenChar) || (prevChar && ASCII_ALNUM_RE.test(prevChar))) {
    return null;
  }
  const closePos = findSingleDollarClose(source, cursor + 1, length);
  if (closePos !== -1 && source.slice(cursor + 1, closePos).trim().length > 0) {
    return closePos + 1;
  }
  return null;
}

/**
 * 识别 Markdown 原文中的数学公式区间（跳过已受保护的代码区间），
 * 供 html-ish 预处理器保护公式内的 `<` / `>` 不被误判成 HTML 标签。
 */
export function getProtectedMathRanges(
  source: string,
  excludedRanges: readonly ProtectedMathRange[],
): ProtectedMathRange[] {
  const ranges: ProtectedMathRange[] = [];
  const isExcluded = (index: number) =>
    excludedRanges.some((range) => index >= range.start && index < range.end);
  const length = source.length;
  let cursor = 0;

  while (cursor < length) {
    if (isExcluded(cursor)) {
      cursor += 1;
      continue;
    }

    const ch = source.charCodeAt(cursor);
    if (ch === 0x5c) {
      const end = matchProtectedBackslashMath(source, cursor);
      if (end !== null) {
        ranges.push({ start: cursor, end });
        cursor = end;
      } else {
        cursor += 2;
      }
      continue;
    }

    if (ch === 0x24) {
      const end = matchProtectedDollarMath(source, cursor);
      if (end !== null) {
        ranges.push({ start: cursor, end });
        cursor = end;
        continue;
      }
      if (cursor + 1 < length && source.charCodeAt(cursor + 1) === 0x24) {
        cursor += 2;
        continue;
      }
    }

    cursor += 1;
  }

  return ranges;
}

export function markdownMathPlugin(md: MarkdownIt): void {
  md.block.ruler.before("fence", "math_block", mathBlockRule, {
    alt: ["paragraph", "reference", "blockquote", "list"],
  });
  md.inline.ruler.before("escape", "math_inline", mathInlineRule);

  md.renderer.rules.math_inline = (tokens, idx) =>
    `<span class="math-inline">${escapeHtml(tokens[idx]?.content ?? "")}</span>`;
  md.renderer.rules.math_block = (tokens, idx) =>
    `<div class="math-block">${escapeHtml(tokens[idx]?.content ?? "")}</div>\n`;
}
