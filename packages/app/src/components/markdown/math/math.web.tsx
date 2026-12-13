import React, { useMemo, type CSSProperties } from "react";
import { View, type TextStyle } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { Theme } from "@/styles/theme";
import { renderLatexToHtml } from "./katex-render.web";
import "./katex.css";

type MathCssProperties = CSSProperties & {
  "--paseo-math-error"?: string;
};

interface MarkdownInlineMathProps {
  content: string;
  inheritedStyles?: TextStyle;
}

interface MarkdownBlockMathProps {
  content: string;
}

interface BlockMathHtmlProps {
  content: string;
  color?: string;
  errorColor?: string;
}

function BlockMathHtml({ content, color, errorColor }: BlockMathHtmlProps) {
  const html = useMemo(() => renderLatexToHtml(content, true), [content]);
  const containerStyle = useMemo<MathCssProperties>(
    () => ({
      color,
      "--paseo-math-error": errorColor,
    }),
    [color, errorColor],
  );
  const innerHtml = useMemo(() => ({ __html: html }), [html]);

  return (
    <div
      data-pmath="block"
      className="paseo-math-block"
      style={containerStyle}
      aria-label={content}
      role="math"
    >
      <div className="paseo-math-block-inner" dangerouslySetInnerHTML={innerHtml} />
    </div>
  );
}

const ThemedBlockMathHtml = withUnistyles(BlockMathHtml);

function blockMathThemeMapping(theme: Theme): Partial<BlockMathHtmlProps> {
  return {
    color: theme.colors.foreground,
    errorColor: theme.colors.foregroundMuted,
  };
}

export function MarkdownInlineMath({ content, inheritedStyles }: MarkdownInlineMathProps) {
  const html = useMemo(() => renderLatexToHtml(content, false), [content]);
  const inheritedColor =
    typeof inheritedStyles?.color === "string" ? inheritedStyles.color : undefined;
  const style = useMemo<CSSProperties | undefined>(
    () => (inheritedColor ? { color: inheritedColor } : undefined),
    [inheritedColor],
  );
  const innerHtml = useMemo(() => ({ __html: html }), [html]);

  return (
    <span
      data-pmath="inline"
      className="paseo-math-inline"
      style={style}
      aria-label={content}
      role="math"
      dangerouslySetInnerHTML={innerHtml}
    />
  );
}

export function MarkdownBlockMath({ content }: MarkdownBlockMathProps) {
  return (
    <View style={styles.blockContainer}>
      <ThemedBlockMathHtml content={content} uniProps={blockMathThemeMapping} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  blockContainer: {
    width: "100%",
    minWidth: 0,
    marginVertical: theme.spacing[2],
    paddingVertical: theme.spacing[1],
  },
}));
