/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import React, { type ReactNode } from "react";
import type { ViewStyle } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import { darkTheme, type Theme } from "@/styles/theme";
import { ProviderUsageCard } from "./card";
import type { ProviderUsage } from "./types";

const state = vi.hoisted(() => ({
  language: "zh-CN",
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (build: (theme: Theme) => Record<string, ViewStyle>) =>
      new Proxy(
        {},
        {
          get: (_target, name: string) => build(darkTheme)[name],
        },
      ),
  },
  withUnistyles: (Component: unknown) => Component,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: state.language },
  }),
}));

vi.mock("@/components/provider-icons", () => ({
  getProviderIcon: () => () => null,
}));

vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => React.createElement("span", { "data-testid": "loading-spinner" }),
}));

vi.mock("@/components/ui/status-badge", () => ({
  StatusBadge: ({ label }: { label: string }) => React.createElement("span", null, label),
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
  }: {
    children: ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      {
        type: "button",
        disabled,
        "data-testid": testID,
        onClick: onPress,
      },
      children,
    ),
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    Pressable: ({
      children,
      onPress,
      disabled,
      testID,
    }: {
      children: ReactNode;
      onPress?: () => void;
      disabled?: boolean;
      testID?: string;
    }) =>
      React.createElement(
        "button",
        {
          type: "button",
          disabled,
          "data-testid": testID,
          onClick: onPress,
        },
        children,
      ),
  };
});

const agyIdleUsage: ProviderUsage = {
  providerId: "agy",
  displayName: "Antigravity",
  status: "unavailable",
  manualOnly: true,
  planLabel: null,
  windows: [],
};

const agyAvailableUsage: ProviderUsage = {
  providerId: "agy",
  displayName: "Antigravity",
  status: "available",
  manualOnly: true,
  planLabel: null,
  sourceLabel: "agy /usage",
  fetchedAt: new Date().toISOString(),
  windows: [
    {
      id: "gemini-5h",
      label: "Gemini Models · 5h",
      usedPct: 22,
      remainingPct: 78,
    },
  ],
};

const agyErrorUsage: ProviderUsage = {
  providerId: "agy",
  displayName: "Antigravity",
  status: "error",
  manualOnly: true,
  planLabel: null,
  error: "agy CLI 未登录",
  windows: [],
};

const claudeUnavailableUsage: ProviderUsage = {
  providerId: "claude",
  displayName: "Claude",
  status: "unavailable",
  planLabel: null,
  windows: [],
};

describe("ProviderUsageCard", () => {
  afterEach(() => {
    cleanup();
    state.language = "zh-CN";
  });

  it("manualOnly 未查询状态下不显示 Unavailable，并支持点击手动查询", () => {
    const onManualRefresh = vi.fn();
    const { container, getByTestId } = render(
      <ProviderUsageCard usage={agyIdleUsage} onManualRefresh={onManualRefresh} />,
    );

    expect(container.textContent).not.toContain("Unavailable");
    expect(container.textContent).toContain("按需手动查询");
    const button = getByTestId("provider-usage-manual-refresh-agy");
    expect(button.textContent).toContain("查询额度");

    fireEvent.click(button);
    expect(onManualRefresh).toHaveBeenCalledTimes(1);
  });

  it("manualOnly 查询成功后展示额度窗口并切换为手动刷新按钮", () => {
    const onManualRefresh = vi.fn();
    const { container, getByTestId } = render(
      <ProviderUsageCard usage={agyAvailableUsage} onManualRefresh={onManualRefresh} />,
    );

    expect(container.textContent).toContain("Gemini Models · 5h");
    expect(container.textContent).toContain("22%");
    expect(container.textContent).toContain("agy /usage");
    const button = getByTestId("provider-usage-manual-refresh-agy");
    expect(button.textContent).toContain("刷新");

    fireEvent.click(button);
    expect(onManualRefresh).toHaveBeenCalledTimes(1);
  });

  it("manualOnly 出错时展示错误信息与重试按钮", () => {
    const onManualRefresh = vi.fn();
    const { container, getByTestId } = render(
      <ProviderUsageCard usage={agyErrorUsage} onManualRefresh={onManualRefresh} />,
    );

    expect(container.textContent).toContain("Error");
    expect(container.textContent).toContain("agy CLI 未登录");
    const button = getByTestId("provider-usage-manual-refresh-agy");
    expect(button.textContent).toContain("重试");
  });

  it("compact 模式在手动查询中禁用按钮并展示查询中状态", () => {
    const onManualRefresh = vi.fn();
    const { container, getByTestId } = render(
      <ProviderUsageCard
        usage={agyIdleUsage}
        compact
        isManualRefreshing
        onManualRefresh={onManualRefresh}
      />,
    );

    expect(container.textContent).toContain("点击手动查询账号额度");
    const button = getByTestId("provider-usage-manual-refresh-agy") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain("查询中…");
  });

  it("普通提供商保持原有 Unavailable 状态且不渲染手动查询按钮", () => {
    const onManualRefresh = vi.fn();
    const { container, queryByTestId } = render(
      <ProviderUsageCard usage={claudeUnavailableUsage} onManualRefresh={onManualRefresh} />,
    );

    expect(container.textContent).toContain("Unavailable");
    expect(queryByTestId("provider-usage-manual-refresh-claude")).toBeNull();
  });
});
