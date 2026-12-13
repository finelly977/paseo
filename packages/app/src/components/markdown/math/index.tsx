import React, { type ReactNode } from "react";
import type { TextStyle } from "react-native";
import type { ASTNode, RenderRules } from "react-native-markdown-display";
import type { MarkdownStyles } from "../renderer";
import { MarkdownBlockMath, MarkdownInlineMath } from "./math";

export function createMarkdownMathRules(): RenderRules {
  return {
    math_inline: (
      node: ASTNode,
      _children: ReactNode[],
      _parent: ASTNode[],
      _styles: MarkdownStyles,
      inheritedStyles: TextStyle = {},
    ) => (
      <MarkdownInlineMath
        key={node.key}
        content={node.content ?? ""}
        inheritedStyles={inheritedStyles}
      />
    ),
    math_block: (node: ASTNode) => (
      <MarkdownBlockMath key={node.key} content={node.content ?? ""} />
    ),
  };
}
