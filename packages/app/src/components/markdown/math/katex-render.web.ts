import { renderToString } from "katex";

const MAX_CACHE_ENTRIES = 500;
const renderedMathCache = new Map<string, string>();

export function renderLatexToHtml(tex: string, displayMode: boolean): string {
  const key = `${displayMode ? "D" : "I"}\0${tex}`;
  const cached = renderedMathCache.get(key);
  if (cached !== undefined) {
    // Refresh insertion order for simple LRU behavior.
    renderedMathCache.delete(key);
    renderedMathCache.set(key, cached);
    return cached;
  }

  let html: string;
  try {
    html = renderToString(tex, {
      displayMode,
      output: "html",
      throwOnError: false,
      strict: false,
      trust: false,
      errorColor: "var(--paseo-math-error, currentColor)",
    });
  } catch {
    const escaped = tex.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    html = `<span class="katex-error">${escaped}</span>`;
  }

  if (renderedMathCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = renderedMathCache.keys().next().value;
    if (oldestKey !== undefined) {
      renderedMathCache.delete(oldestKey);
    }
  }
  renderedMathCache.set(key, html);
  return html;
}
