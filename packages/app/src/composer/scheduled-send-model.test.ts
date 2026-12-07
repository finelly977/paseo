import { describe, expect, it } from "vitest";
import {
  computeScheduledMessagesRefetchInterval,
  parseSendDelayMinutes,
} from "./scheduled-send-model";

describe("定时发送分钟数", () => {
  it("接受 1 分钟至 7 天的整数", () => {
    expect(parseSendDelayMinutes("1")).toBe(1);
    expect(parseSendDelayMinutes(" 15 ")).toBe(15);
    expect(parseSendDelayMinutes("10080")).toBe(10080);
  });
  it("拒绝空值、负数、小数和隐式数字转换", () => {
    for (const value of ["", "0", "-1", "1.5", "1e2", "0x10", "Infinity", "10081"])
      expect(parseSendDelayMinutes(value)).toBeNull();
  });
});

describe("定时消息轮询间隔", () => {
  const now = Date.parse("2026-12-07T10:00:00.000Z");

  it("无待发送消息或仅有失败消息时不轮询", () => {
    expect(computeScheduledMessagesRefetchInterval({ status: "success", messages: [], now })).toBe(
      false,
    );
    expect(
      computeScheduledMessagesRefetchInterval({ status: "pending", messages: undefined, now }),
    ).toBe(false);
    expect(
      computeScheduledMessagesRefetchInterval({
        status: "success",
        messages: [{ status: "failed", sendAt: new Date(now - 60_000).toISOString() }],
        now,
      }),
    ).toBe(false);
  });

  it("查询失败时以 15 秒退避重试", () => {
    expect(
      computeScheduledMessagesRefetchInterval({ status: "error", messages: undefined, now }),
    ).toBe(15_000);
  });

  it("发送中或 5 秒内到期的消息按 2 秒轮询", () => {
    expect(
      computeScheduledMessagesRefetchInterval({
        status: "success",
        messages: [{ status: "sending", sendAt: new Date(now + 60_000).toISOString() }],
        now,
      }),
    ).toBe(2_000);
    expect(
      computeScheduledMessagesRefetchInterval({
        status: "success",
        messages: [{ status: "waiting", sendAt: new Date(now + 5_000).toISOString() }],
        now,
      }),
    ).toBe(2_000);
    expect(
      computeScheduledMessagesRefetchInterval({
        status: "success",
        messages: [{ status: "waiting", sendAt: new Date(now - 1_000).toISOString() }],
        now,
      }),
    ).toBe(2_000);
  });

  it("远期等待消息按到期前动态退避且上限 30 秒", () => {
    expect(
      computeScheduledMessagesRefetchInterval({
        status: "success",
        messages: [{ status: "waiting", sendAt: new Date(now + 12_000).toISOString() }],
        now,
      }),
    ).toBe(10_000);
    expect(
      computeScheduledMessagesRefetchInterval({
        status: "success",
        messages: [
          { status: "waiting", sendAt: new Date(now + 300_000).toISOString() },
          { status: "waiting", sendAt: new Date(now + 180_000).toISOString() },
        ],
        now,
      }),
    ).toBe(30_000);
  });
});
