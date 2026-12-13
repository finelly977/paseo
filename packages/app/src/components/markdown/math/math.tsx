import React, { useMemo } from "react";
import { ScrollView, View, type TextStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { MarkdownTextSpan } from "@/components/markdown-text";
import { formatLatexForNativeText } from "./math-text-fallback";

interface MarkdownInlineMathProps {
  content: string;
  inheritedStyles?: TextStyle;
}

interface MarkdownBlockMathProps {
  content: string;
}

export function MarkdownInlineMath({ content, inheritedStyles }: MarkdownInlineMathProps) {
  const formatted = useMemo(() => formatLatexForNativeText(content), [content]);
  const textStyle = useMemo(() => [styles.inlineText, inheritedStyles], [inheritedStyles]);

  return <MarkdownTextSpan style={textStyle}>{formatted}</MarkdownTextSpan>;
}

export function MarkdownBlockMath({ content }: MarkdownBlockMathProps) {
  const formatted = useMemo(() => formatLatexForNativeText(content), [content]);

  return (
    <View style={styles.blockContainer}>
      <ScrollView
        horizontal
        nestedScrollEnabled
        directionalLockEnabled
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.blockScrollContent}
      >
        <MarkdownTextSpan style={styles.blockText}>{formatted}</MarkdownTextSpan>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  inlineText: {
    fontStyle: "italic",
    color: theme.colors.foreground,
  },
  blockContainer: {
    width: "100%",
    minWidth: 0,
    marginVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
  },
  blockScrollContent: {
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  blockText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    lineHeight: Math.round(theme.fontSize.base * 1.45),
    textAlign: "center",
  },
}));
