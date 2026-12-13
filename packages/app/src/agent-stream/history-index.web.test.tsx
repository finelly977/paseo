/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationHistoryIndexEntry } from "./history-index-model";
import { RetainedPanelActivity } from "@/components/retained-panel";
import { ConversationHistoryIndex, resolveActiveHistoryIndexEntry } from "./history-index.web";

const { matchMediaMock, theme } = vi.hoisted(() => {
  const hoistedMatchMediaMock = vi.fn((_query: string) => ({
    matches: false,
    media: "",
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  const hoistedTheme = {
    spacing: { 1: 4, 2: 8, 3: 12, 4: 16 },
    iconSize: { sm: 14, md: 18, lg: 22 },
    borderWidth: { 1: 1 },
    borderRadius: { full: 999, md: 6, lg: 8 },
    fontSize: { xs: 11, sm: 13, base: 15 },
    fontWeight: { medium: "500" },
    colors: {
      surface1: "#111",
      surface2: "#222",
      foreground: "#fff",
      foregroundMuted: "#aaa",
      border: "#555",
    },
  };
  return { matchMediaMock: hoistedMatchMediaMock, theme: hoistedTheme };
});

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) => (typeof factory === "function" ? factory(theme) : factory),
  },
}));

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty" },
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

interface MockResizeInstance {
  callback: ResizeObserverCallback;
  observesBand: boolean;
}

let resizeInstances: MockResizeInstance[] = [];

const EMPTY_VIEWPORT_REF = { current: null };

function entry(index: number): ConversationHistoryIndexEntry {
  return {
    id: `turn-${index}`,
    title: `Turn ${index}`,
    preview: `Preview ${index}`,
    sourceIndex: index,
  };
}

function mockRailMetrics(rail: HTMLElement, clientHeight: number, scrollHeight: number) {
  Object.defineProperty(rail, "clientHeight", { configurable: true, value: clientHeight });
  Object.defineProperty(rail, "scrollHeight", { configurable: true, value: scrollHeight });
}

describe("ConversationHistoryIndex web rail", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      value: true,
      configurable: true,
    });
    Object.defineProperty(window, "matchMedia", { configurable: true, value: matchMediaMock });
    resizeInstances = [];
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      value: class ResizeObserver {
        callback: ResizeObserverCallback;
        observesBand = false;
        constructor(callback: ResizeObserverCallback) {
          this.callback = callback;
          resizeInstances.push(this);
        }
        observe(target: Element) {
          // 组件观察的是 band（原生 div，无 RNW layout handler）；RNW 观察的是带 handler 的 View
          if (!("__reactLayoutHandler" in target)) {
            this.observesBand = true;
          }
        }
        unobserve() {}
        disconnect() {}
      },
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = null;
    container?.remove();
    container = null;
    resizeInstances = [];
    vi.restoreAllMocks();
  });

  function triggerBandResize(height: number) {
    const instance = resizeInstances.find((candidate) => candidate.observesBand);
    act(() => {
      instance?.callback?.(
        [{ contentRect: { height } } as ResizeObserverEntry],
        {} as ResizeObserver,
      );
    });
  }

  function renderIndex(entryCount: number, bandHeight: number): HTMLElement {
    const entries = Array.from({ length: entryCount }, (_, index) => entry(index));
    act(() => {
      root?.render(<ConversationHistoryIndex entries={entries} viewportRef={EMPTY_VIEWPORT_REF} />);
    });
    triggerBandResize(bandHeight);
    const rail = container?.querySelector('[role="navigation"]');
    if (!(rail instanceof HTMLElement)) {
      throw new Error("rail 未渲染");
    }
    mockRailMetrics(rail, 480, (entryCount - 1) * 8 + 12);
    // 轨道 DOM 尺寸就绪后重新触发测量，让“保持底部”的 effect 在真实尺寸下运行。
    triggerBandResize(bandHeight + 1);
    triggerBandResize(bandHeight);
    return rail;
  }

  function waveScales(rail: HTMLElement): Map<number, number> {
    const markers = rail.querySelectorAll('div[aria-hidden="true"]');
    return new Map(
      Array.from(markers, (marker): [number, number] => {
        const match = (marker as HTMLElement).style.transform.match(/scaleX\(([\d.]+)\)/);
        const index = Number(marker.parentElement?.getAttribute("data-history-index"));
        return [index, match ? Number(match[1]) : 0];
      }),
    );
  }

  it("索引超出轨道高度时默认显示最新（底部）", () => {
    const rail = renderIndex(200, 800);

    const maxScroll = 199 * 8 + 12 - 480;
    expect(maxScroll).toBeGreaterThan(0);
    expect(rail.scrollTop).toBe(maxScroll);
  });

  it("轨道需要滚动时悬停仍产生山峰动画", async () => {
    const rail = renderIndex(200, 800);
    // 修复后默认滚到底部，悬停波浪应跟随到最新刻度区域
    expect(rail.scrollTop).toBe(199 * 8 + 12 - 480);
    rail.getBoundingClientRect = () =>
      ({
        top: 160,
        bottom: 640,
        height: 480,
        left: 0,
        right: 32,
        width: 32,
        x: 0,
        y: 160,
      }) as DOMRect;

    act(() => {
      rail.dispatchEvent(new MouseEvent("mousemove", { clientY: 400, bubbles: true }));
    });
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });

    const scales = waveScales(rail);
    expect(scales.size).toBeLessThan(100);
    // 指针位于 1364，最近的刻度中心在 170 * 8 + 6 = 1366。
    expect(scales.get(170)).toBeCloseTo(2.75, 1);
    expect(scales.get(170)).toBeGreaterThan(scales.get(171) ?? 0);
    expect(scales.get(199)).toBe(1);
    expect(scales.has(0)).toBe(false);
  });

  it("轨道滚动到历史位置后悬停仍产生山峰动画", async () => {
    const rail = renderIndex(200, 800);
    rail.getBoundingClientRect = () =>
      ({
        top: 160,
        bottom: 640,
        height: 480,
        left: 0,
        right: 32,
        width: 32,
        x: 0,
        y: 160,
      }) as DOMRect;
    rail.scrollTop = 500;
    act(() => {
      rail.dispatchEvent(new Event("scroll", { bubbles: true }));
    });

    act(() => {
      rail.dispatchEvent(new MouseEvent("mousemove", { clientY: 400, bubbles: true }));
    });
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });

    const scales = waveScales(rail);
    // 指针位于 740，最近的刻度中心在 92 * 8 + 6 = 742。
    expect(scales.get(92)).toBeCloseTo(2.75, 1);
    expect(scales.get(60)).toBe(1);
  });

  it("条目远超轨道高度时，悬停波浪仍只在可见区域内局部出现", async () => {
    const rail = renderIndex(1000, 800);
    // 内容高度 = 999*8 + 12 = 8004，默认滚到底部 scrollTop = 7524
    expect(rail.scrollTop).toBe(7524);
    rail.getBoundingClientRect = () =>
      ({
        top: 160,
        bottom: 640,
        height: 480,
        left: 0,
        right: 32,
        width: 32,
        x: 0,
        y: 160,
      }) as DOMRect;

    act(() => {
      rail.dispatchEvent(new MouseEvent("mousemove", { clientY: 400, bubbles: true }));
    });
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });

    const scales = waveScales(rail);
    expect(scales.size).toBeLessThan(100);
    // 指针内容坐标 = 240 + 7524 = 7764，索引 970 的刻度中心为 7766。
    expect(scales.get(970)).toBeCloseTo(2.75, 1);
    // 波浪半径 = 480 * 0.14 ≈ 67px，约 8 个刻度：可见区域内远离指针处完全不动
    expect(scales.get(999)).toBe(1);
    expect(scales.has(0)).toBe(false);
  });

  it("悬停刻度中心预览本轮，快速点击时按实际点击位置跳转", async () => {
    const entries = Array.from({ length: 35 }, (_, index) => entry(index));
    const navigate = vi.fn();
    act(() => {
      root?.render(
        <ConversationHistoryIndex
          entries={entries}
          viewportRef={EMPTY_VIEWPORT_REF}
          onNavigate={navigate}
        />,
      );
    });
    triggerBandResize(800);
    const rail = container?.querySelector('[role="navigation"]');
    if (!(rail instanceof HTMLElement)) throw new Error("未渲染历史索引");
    rail.getBoundingClientRect = () => ({ top: 100, height: 284, width: 32 }) as DOMRect;
    const center = (index: number) => 100 + index * 8 + 6;
    act(() => {
      rail.dispatchEvent(new MouseEvent("mousemove", { clientY: center(33), bubbles: true }));
    });
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(rail.nextElementSibling?.textContent).toContain("Preview 33");
    expect(waveScales(rail).get(33)).toBeCloseTo(2.75);
    act(() => {
      rail.dispatchEvent(new MouseEvent("mousemove", { clientY: center(32), bubbles: true }));
      rail.dispatchEvent(
        new MouseEvent("click", { clientY: center(32), detail: 1, bubbles: true }),
      );
    });
    expect(navigate).toHaveBeenCalledExactlyOnceWith(entries[32]);
    expect(rail.nextElementSibling).toBeNull();
  });

  it("轨道向上滚轮按刻度密度阻尼推进，不会一格就跳到顶部对话", () => {
    // 75 轮对话：contentHeight = 74*8+12 = 604，maxScroll = 124
    const rail = renderIndex(75, 800);
    expect(rail.scrollTop).toBe(124);

    const wheel = new WheelEvent("wheel", {
      deltaY: -100,
      deltaMode: 0,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      rail.dispatchEvent(wheel);
    });

    expect(wheel.defaultPrevented).toBe(true);
    // 仅向上滚动 28px（约 3.5 轮），远未触顶归零
    expect(rail.scrollTop).toBeCloseTo(96, 1);
    expect(rail.querySelector('[data-history-index="0"]')).toBeNull();
    expect(rail.querySelector('[data-history-index="74"]')).not.toBeNull();
  });

  it("面板经由隐藏保活恢复可见时，自动恢复底部或上次滚动位置，不被浏览器归零跳顶", () => {
    const entries = Array.from({ length: 200 }, (_, index) => entry(index));
    const maxScroll = 199 * 8 + 12 - 480;

    act(() => {
      root?.render(
        <RetainedPanelActivity active>
          <ConversationHistoryIndex entries={entries} viewportRef={EMPTY_VIEWPORT_REF} />
        </RetainedPanelActivity>,
      );
    });
    triggerBandResize(800);
    const rail = container?.querySelector('[role="navigation"]');
    if (!(rail instanceof HTMLElement)) {
      throw new Error("rail 未渲染");
    }
    mockRailMetrics(rail, 480, 199 * 8 + 12);
    triggerBandResize(801);
    triggerBandResize(800);
    expect(rail.scrollTop).toBe(maxScroll);

    // 模拟切走标签（RetainedPanel 设为 display:none）：Chromium 归零 scrollTop 且高度变 0
    act(() => {
      root?.render(
        <RetainedPanelActivity active={false}>
          <ConversationHistoryIndex entries={entries} viewportRef={EMPTY_VIEWPORT_REF} />
        </RetainedPanelActivity>,
      );
    });
    mockRailMetrics(rail, 0, 0);
    rail.scrollTop = 0;
    act(() => {
      rail.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    triggerBandResize(0);

    // 切回同一标签：高度与之前一致（800），组件应主动恢复最新位置而非停留在 0
    mockRailMetrics(rail, 480, 199 * 8 + 12);
    act(() => {
      root?.render(
        <RetainedPanelActivity active>
          <ConversationHistoryIndex entries={entries} viewportRef={EMPTY_VIEWPORT_REF} />
        </RetainedPanelActivity>,
      );
    });
    triggerBandResize(800);
    expect(rail.scrollTop).toBe(maxScroll);

    // 用户主动上滚到中间位置（600）后再次隐藏再切回，应保留在 600 而非归零
    rail.scrollTop = 600;
    act(() => {
      rail.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    act(() => {
      root?.render(
        <RetainedPanelActivity active={false}>
          <ConversationHistoryIndex entries={entries} viewportRef={EMPTY_VIEWPORT_REF} />
        </RetainedPanelActivity>,
      );
    });
    mockRailMetrics(rail, 0, 0);
    rail.scrollTop = 0;
    triggerBandResize(0);

    mockRailMetrics(rail, 480, 199 * 8 + 12);
    act(() => {
      root?.render(
        <RetainedPanelActivity active>
          <ConversationHistoryIndex entries={entries} viewportRef={EMPTY_VIEWPORT_REF} />
        </RetainedPanelActivity>,
      );
    });
    triggerBandResize(800);
    expect(rail.scrollTop).toBe(600);
  });

  it("保活隐藏时断开 MutationObserver，激活期间合并高频 DOM 变更", () => {
    vi.useFakeTimers();
    const OriginalMutationObserver = globalThis.MutationObserver;
    const observers: Array<{
      callback: MutationCallback;
      connected: boolean;
      disconnectCount: number;
    }> = [];
    Object.defineProperty(globalThis, "MutationObserver", {
      configurable: true,
      value: class MockMutationObserver {
        private state: (typeof observers)[number];
        constructor(callback: MutationCallback) {
          this.state = { callback, connected: false, disconnectCount: 0 };
          observers.push(this.state);
        }
        observe() {
          this.state.connected = true;
        }
        disconnect() {
          this.state.connected = false;
          this.state.disconnectCount += 1;
        }
        takeRecords() {
          return [];
        }
      },
    });
    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    const cancelRafSpy = vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {});

    try {
      const entries = [entry(0), entry(1)];
      const renderTree = (active: boolean) => (
        <RetainedPanelActivity active={active}>
          <div>
            <div data-testid="agent-chat-scroll" />
            <ConversationHistoryIndex entries={entries} viewportRef={EMPTY_VIEWPORT_REF} />
          </div>
        </RetainedPanelActivity>
      );

      act(() => {
        root?.render(renderTree(true));
      });
      triggerBandResize(800);
      expect(observers).toHaveLength(1);
      expect(observers[0]?.connected).toBe(true);

      // 先消费首次挂载排队的 rAF
      const initialRafCount = rafSpy.mock.calls.length;
      act(() => {
        for (const cb of rafCallbacks.splice(0)) cb(0);
      });

      const scrollEl = container?.querySelector('[data-testid="agent-chat-scroll"]');
      if (!(scrollEl instanceof HTMLElement)) {
        throw new Error("scrollContainer 未渲染");
      }
      const record = { target: scrollEl } as unknown as MutationRecord;
      // 连续触发 5 次变更，应合并为 1 次延迟后的 rAF，且不反复 cancelAnimationFrame
      for (let i = 0; i < 5; i += 1) {
        observers[0]?.callback([record], {} as MutationObserver);
      }
      expect(rafSpy.mock.calls.length).toBe(initialRafCount);
      expect(cancelRafSpy).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(100);
      });
      expect(rafSpy.mock.calls.length).toBe(initialRafCount + 1);

      // 切到隐藏保活后断开观察器
      act(() => {
        root?.render(renderTree(false));
      });
      expect(observers[0]?.connected).toBe(false);
      expect(observers[0]?.disconnectCount).toBe(1);

      // 重新激活后恢复观察
      act(() => {
        root?.render(renderTree(true));
      });
      expect(observers).toHaveLength(2);
      expect(observers[1]?.connected).toBe(true);
    } finally {
      Object.defineProperty(globalThis, "MutationObserver", {
        configurable: true,
        value: OriginalMutationObserver,
      });
      vi.useRealTimers();
    }
  });
});

describe("resolveActiveHistoryIndexEntry", () => {
  it("keeps the newest turn active while tool calls extend a conversation at the bottom", () => {
    const entries = [entry(0), entry(1)];
    const active = resolveActiveHistoryIndexEntry({
      entries,
      mountedEntries: [
        { entry: entries[0]!, top: 180, height: 40 },
        { entry: entries[1]!, top: 620, height: 40 },
      ],
      targetY: 320,
      isAtBottom: true,
    });

    expect(active?.id).toBe("turn-1");
  });

  it("uses the nearest preceding user turn after the user scrolls upward", () => {
    const entries = [entry(0), entry(1), entry(2)];
    const active = resolveActiveHistoryIndexEntry({
      entries,
      mountedEntries: [
        { entry: entries[0]!, top: 100, height: 40 },
        { entry: entries[1]!, top: 280, height: 40 },
        { entry: entries[2]!, top: 500, height: 40 },
      ],
      targetY: 360,
      isAtBottom: false,
    });

    expect(active?.id).toBe("turn-1");
  });

  it("keeps the latest turn active when scrolling up slightly inside a tall latest assistant reply", () => {
    const entries = Array.from({ length: 20 }, (_, index) => entry(index));
    // 用户在最新第 19 轮的长回复（高度 1800px，top=-200..bottom=1600，跨过 targetY=340）中稍微上滚，
    // 即使其几何中心 center=700 > targetY，且上方挂载了更早轮次或零高隐藏节点，仍应保持在 turn-19 而非跳回 turn-0。
    const active = resolveActiveHistoryIndexEntry({
      entries,
      mountedEntries: [
        { entry: entries[0]!, top: -9000, height: 48 },
        { entry: entries[0]!, top: 0, height: 0 },
        { entry: entries[18]!, top: -420, height: 120 },
        { entry: entries[19]!, top: -200, height: 1800 },
      ],
      targetY: 340,
      isAtBottom: false,
    });

    expect(active?.id).toBe("turn-19");
  });
});
