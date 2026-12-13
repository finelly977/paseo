const LATEX_SYMBOLS: Readonly<Record<string, string>> = {
  alpha: "α",
  beta: "β",
  gamma: "γ",
  delta: "δ",
  epsilon: "ϵ",
  varepsilon: "ε",
  zeta: "ζ",
  eta: "η",
  theta: "θ",
  vartheta: "ϑ",
  iota: "ι",
  kappa: "κ",
  lambda: "λ",
  mu: "μ",
  nu: "ν",
  xi: "ξ",
  pi: "π",
  varpi: "ϖ",
  rho: "ρ",
  varrho: "ϱ",
  sigma: "σ",
  varsigma: "ς",
  tau: "τ",
  upsilon: "υ",
  phi: "ϕ",
  varphi: "φ",
  chi: "χ",
  psi: "ψ",
  omega: "ω",
  Gamma: "Γ",
  Delta: "Δ",
  Theta: "Θ",
  Lambda: "Λ",
  Xi: "Ξ",
  Pi: "Π",
  Sigma: "Σ",
  Upsilon: "Υ",
  Phi: "Φ",
  Psi: "Ψ",
  Omega: "Ω",
  infty: "∞",
  partial: "∂",
  nabla: "∇",
  pm: "±",
  mp: "∓",
  times: "×",
  div: "÷",
  cdot: "·",
  cdots: "⋯",
  ldots: "…",
  dots: "…",
  le: "≤",
  leq: "≤",
  ge: "≥",
  geq: "≥",
  ne: "≠",
  neq: "≠",
  approx: "≈",
  equiv: "≡",
  sim: "∼",
  propto: "∝",
  to: "→",
  rightarrow: "→",
  leftarrow: "←",
  leftrightarrow: "↔",
  Rightarrow: "⇒",
  Leftarrow: "⇐",
  Leftrightarrow: "⇔",
  mapsto: "↦",
  in: "∈",
  notin: "∉",
  subset: "⊂",
  subseteq: "⊆",
  supset: "⊃",
  supseteq: "⊇",
  cup: "∪",
  cap: "∩",
  emptyset: "∅",
  varnothing: "∅",
  forall: "∀",
  exists: "∃",
  neg: "¬",
  land: "∧",
  lor: "∨",
  sum: "∑",
  prod: "∏",
  int: "∫",
  iint: "∬",
  oint: "∮",
  sqrt: "√",
  langle: "⟨",
  rangle: "⟩",
  quad: "  ",
  qquad: "    ",
  ",": " ",
  ";": " ",
  ":": " ",
  "!": "",
  " ": " ",
  "{": "{",
  "}": "}",
  "%": "%",
  $: "$",
  _: "_",
  "&": "&",
};

const SUPERSCRIPT_MAP: Readonly<Record<string, string>> = {
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
  "+": "⁺",
  "-": "⁻",
  "=": "⁼",
  "(": "⁽",
  ")": "⁾",
  n: "ⁿ",
  i: "ⁱ",
};

const SUBSCRIPT_MAP: Readonly<Record<string, string>> = {
  "0": "₀",
  "1": "₁",
  "2": "₂",
  "3": "₃",
  "4": "₄",
  "5": "₅",
  "6": "₆",
  "7": "₇",
  "8": "₈",
  "9": "₉",
  "+": "₊",
  "-": "₋",
  "=": "₌",
  "(": "₍",
  ")": "₎",
};

const ACCENT_MAP: Readonly<Record<string, string>> = {
  tilde: "\u0303",
  hat: "\u0302",
  bar: "\u0304",
  vec: "\u20D7",
  dot: "\u0307",
  ddot: "\u0308",
};

function readGroupOrChar(
  source: string,
  index: number,
): { value: string; nextIndex: number } | null {
  let cursor = index;
  while (cursor < source.length && /\s/.test(source.charAt(cursor))) {
    cursor += 1;
  }
  if (cursor >= source.length) return null;
  if (source.charAt(cursor) === "{") {
    let depth = 1;
    let end = cursor + 1;
    while (end < source.length && depth > 0) {
      const ch = source.charAt(end);
      if (ch === "\\" && end + 1 < source.length) {
        end += 2;
        continue;
      }
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
      end += 1;
    }
    return {
      value: source.slice(cursor + 1, Math.max(cursor + 1, end - 1)),
      nextIndex: end,
    };
  }
  if (source.charAt(cursor) === "\\") {
    const cmdMatch = /^\\([A-Za-z]+|.)/.exec(source.slice(cursor));
    if (cmdMatch) {
      return { value: cmdMatch[0], nextIndex: cursor + cmdMatch[0].length };
    }
  }
  return { value: source.charAt(cursor), nextIndex: cursor + 1 };
}

function replaceFractions(input: string): string {
  let result = "";
  let cursor = 0;

  while (cursor < input.length) {
    const match = /^\\(?:d|t)?frac(?![A-Za-z])/.exec(input.slice(cursor));
    if (!match) {
      result += input.charAt(cursor);
      cursor += 1;
      continue;
    }
    const afterCmd = cursor + match[0].length;
    const num = readGroupOrChar(input, afterCmd);
    const den = num ? readGroupOrChar(input, num.nextIndex) : null;
    if (!num || !den) {
      result += match[0];
      cursor = afterCmd;
      continue;
    }
    const cleanNum = replaceFractions(num.value).trim();
    const cleanDen = replaceFractions(den.value).trim();
    const wrapNum = /[+\-\s]/.test(cleanNum) ? `(${cleanNum})` : cleanNum;
    const wrapDen = /[+\-\s]/.test(cleanDen) ? `(${cleanDen})` : cleanDen;
    result += `${wrapNum}/${wrapDen}`;
    cursor = den.nextIndex;
  }

  return result;
}

function mapScriptChars(text: string, table: Readonly<Record<string, string>>): string | null {
  let mapped = "";
  for (const ch of text) {
    const replacement = table[ch];
    if (!replacement) return null;
    mapped += replacement;
  }
  return mapped;
}

/**
 * 将常见 LaTeX 公式转为可读 Unicode 数学文本，供不支持 KaTeX DOM 的移动端原生文本视图降级展示。
 */
export function formatLatexForNativeText(tex: string): string {
  let out = tex.trim();
  if (!out) return "";

  out = out.replace(/\\(?:left|right|big|Big|bigg|Bigg)\b\s*/g, "");
  out = out.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname)\{([^{}]*)\}/g, "$1");
  out = replaceFractions(out);

  // Accents like `\tilde c` or `\bar{x}`
  out = out.replace(
    /\\(tilde|hat|bar|vec|dot|ddot)(?:\{([^{}])\}|\s+([A-Za-z]))/g,
    (_match, accent: string, braced?: string, bare?: string) => {
      const target = braced ?? bare ?? "";
      return `${target}${ACCENT_MAP[accent] ?? ""}`;
    },
  );

  // Named commands and escaped punctuation
  out = out.replace(/\\([A-Za-z]+|[^A-Za-z\s]|\s)/g, (full, cmd: string) => {
    if (cmd in LATEX_SYMBOLS) {
      return LATEX_SYMBOLS[cmd] ?? full;
    }
    // Common upright operators like \max, \min, \sin, \cos, \ln, \log, \exp, \lim
    if (/^(?:max|min|sup|inf|lim|sin|cos|tan|cot|sec|csc|ln|log|exp|det|dim|arg|mod)$/.test(cmd)) {
      return cmd;
    }
    return full;
  });

  // Simple superscripts & subscripts (`^2`, `_1`, `^{12}`)
  out = out.replace(
    /\^(?:\{([^{}]+)\}|([0-9+\-=()ni]))/g,
    (full, braced?: string, single?: string) => {
      const raw = braced ?? single ?? "";
      const mapped = mapScriptChars(raw, SUPERSCRIPT_MAP);
      return mapped ?? full;
    },
  );
  out = out.replace(
    /_(?:\{([^{}]+)\}|([0-9+\-=()]))/g,
    (full, braced?: string, single?: string) => {
      const raw = braced ?? single ?? "";
      const mapped = mapScriptChars(raw, SUBSCRIPT_MAP);
      return mapped ?? full;
    },
  );

  return out.replace(/[ \t]+\n/g, "\n").replace(/\n[ \t]+/g, "\n");
}
