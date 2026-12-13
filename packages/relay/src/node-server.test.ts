import { once } from "node:events";
import { request } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import {
  createClientChannel,
  createDaemonChannel,
  exportPublicKey,
  generateKeyPair,
  type Transport,
} from "./e2ee.js";
import { createNodeRelayServer, type NodeRelayServerOptions } from "./node-server.js";

const text = (data: string) => ({ data, binary: false });
const binary = (data: number[]) => ({ data, binary: true });

function useTransport(ws: WebSocket, binaryFrames: boolean[]): Transport {
  ws.binaryType = "arraybuffer";
  const transport: Transport = {
    send: (data) => {
      binaryFrames.push(typeof data !== "string");
      ws.send(data);
    },
    close: (code, reason) => ws.close(code, reason),
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  ws.on("message", (raw, isBinary) => {
    if (isBinary && !(raw instanceof ArrayBuffer)) throw new Error("Expected ArrayBuffer");
    transport.onmessage?.({ data: raw instanceof ArrayBuffer ? raw : raw.toString(), isBinary });
  });
  ws.on("close", (code, reason) => transport.onclose?.(code, reason.toString()));
  ws.on("error", (error) => transport.onerror?.(error));
  return transport;
}

function upgradeResponse(url: string) {
  return new Promise<{ status?: number; body: string }>((resolve, reject) => {
    const req = request(url, {
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": Buffer.alloc(16, 1).toString("base64"),
      },
    });
    req.on("error", reject);
    req.on("response", (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (chunk: string) => {
        body += chunk;
      });
      res.on("end", () => resolve({ status: res.statusCode, body }));
      res.on("error", reject);
    });
    req.on("upgrade", (_res, socket) => {
      socket.destroy();
      reject(new Error("Unexpected WebSocket upgrade"));
    });
    req.end();
  });
}

describe("Node relay", () => {
  let relay: ReturnType<typeof createNodeRelayServer> | undefined;

  afterEach(async () => {
    await relay?.close();
    relay = undefined;
  });

  async function start(options?: NodeRelayServerOptions) {
    const active = createNodeRelayServer({ ...options, port: 0 });
    relay = active;
    await active.listen();
    const address = active.address();
    if (!address || typeof address === "string") throw new Error("Expected relay TCP address");
    const origin = `http://127.0.0.1:${address.port}`;

    function connect(role: "client" | "server", params?: Record<string, string>) {
      const query = new URLSearchParams({ serverId: "room", role, ...params });
      const ws = new WebSocket(`ws://127.0.0.1:${address.port}/ws?${query}`);
      const frames: Array<ReturnType<typeof text> | ReturnType<typeof binary>> = [];
      ws.on("message", (data, isBinary) => {
        if (!isBinary) frames.push(text(data.toString()));
        else if (Buffer.isBuffer(data)) frames.push(binary([...data]));
        else if (data instanceof ArrayBuffer) frames.push(binary([...new Uint8Array(data)]));
        else throw new Error("Unexpected WebSocket payload");
      });
      const opened = once(ws, "open");
      const closed = new Promise<[number, string]>((resolve) => {
        ws.once("close", (code, reason) => resolve([code, reason.toString()]));
      });
      return { ws, opened, closed, frames };
    }

    async function open(role: "client" | "server", params?: Record<string, string>) {
      const peer = connect(role, params);
      await peer.opened;
      return peer;
    }

    return { active, origin, connect, open };
  }

  it("提供健康检查并区分普通 HTTP 与升级请求", async () => {
    const { origin } = await start();
    const health = await fetch(`${origin}/health`);
    expect(health.status).toBe(200);
    expect(health.headers.get("content-type")).toBe("application/json");
    await expect(health.json()).resolves.toEqual({ status: "ok" });
    for (const [path, status, body] of [
      ["/ws", 426, "Expected WebSocket upgrade"],
      ["/missing", 404, "Not found"],
    ] as const) {
      const response = await fetch(origin + path);
      expect(response.status).toBe(status);
      await expect(response.text()).resolves.toBe(body);
    }
  });

  it.each([
    ["/missing?serverId=room&role=server", 404, "Not found"],
    ["/ws?role=server", 400, "Missing serverId parameter"],
    ["/ws?serverId=room", 400, "Missing or invalid role parameter"],
    ["/ws?serverId=room&role=other", 400, "Missing or invalid role parameter"],
    ["/ws?serverId=room&role=server&v=3", 400, "Invalid v parameter (expected 1 or 2)"],
  ])("拒绝升级 %s", async (path, status, body) => {
    const { origin } = await start();
    await expect(upgradeResponse(origin + path)).resolves.toEqual({ status, body });
  });

  it("v1 双向保留帧类型，替换同角色连接且隔离不同版本和房间", async () => {
    const { open } = await start();
    const server = await open("server");
    const client = await open("client", { v: " \t" });
    const other = await open("client", { v: "1", serverId: "another-room" });
    const control = await open("server", { v: " 2 " });
    await vi.waitFor(() =>
      expect(control.frames).toEqual([text('{"type":"sync","connectionIds":[]}')]),
    );

    server.ws.send("给客户端");
    server.ws.send(Buffer.from([0, 255]));
    client.ws.send("给服务端");
    client.ws.send(Buffer.from([1, 254]));
    await vi.waitFor(() => {
      expect(client.frames).toEqual([text("给客户端"), binary([0, 255])]);
      expect(server.frames).toEqual([text("给服务端"), binary([1, 254])]);
    });
    expect(other.frames).toEqual([]);
    expect(control.frames).toHaveLength(1);

    const replacement = await open("server", { v: "1" });
    await expect(server.closed).resolves.toEqual([1008, "Replaced by new connection"]);
    client.ws.send("给新服务端");
    await vi.waitFor(() => expect(replacement.frames).toEqual([text("给新服务端")]));
  });

  it("v2 分配连接标识，控制通道同步、替换、回复 ping 并通报断开", async () => {
    const { open } = await start();
    const control = await open("server", { v: "2" });
    await open("client", { v: "2" });
    const client = await open("client", { v: "2", connectionId: "  explicit  " });
    await vi.waitFor(() => expect(control.frames).toHaveLength(3));
    expect(JSON.parse(control.frames[0].data.toString())).toEqual({
      type: "sync",
      connectionIds: [],
    });
    const assigned = JSON.parse(control.frames[1].data.toString());
    expect(assigned).toEqual({
      type: "connected",
      connectionId: expect.stringMatching(/^conn_[0-9a-f]{16}$/),
    });
    expect(control.frames[2]).toEqual(text('{"type":"connected","connectionId":"explicit"}'));

    const replacement = await open("server", { v: "2" });
    await expect(control.closed).resolves.toEqual([1008, "Replaced by new connection"]);
    replacement.ws.send("not JSON");
    replacement.ws.send(Buffer.from('{"type":"ping"}'));
    replacement.ws.send('{"type":"ping"}');
    await vi.waitFor(() => expect(replacement.frames).toHaveLength(2));
    expect(replacement.frames[0]).toEqual(
      text(
        JSON.stringify({
          type: "sync",
          connectionIds: [assigned.connectionId, "explicit"],
        }),
      ),
    );
    expect(replacement.frames[1].binary).toBe(false);
    expect(JSON.parse(replacement.frames[1].data.toString())).toEqual({
      type: "pong",
      ts: expect.any(Number),
    });
    client.ws.close();
    await vi.waitFor(() =>
      expect(replacement.frames[2]).toEqual(
        text('{"type":"disconnected","connectionId":"explicit"}'),
      ),
    );
  });

  it("v2 缓冲最近 200 帧并按序刷出，服务端数据通道替换后仍可向同组客户端广播", async () => {
    const { open } = await start();
    const route = { v: "2", connectionId: "shared" };
    const client = await open("client", route);
    const second = await open("client", route);
    const wrongGroup = await open("client", { ...route, connectionId: "other" });
    for (let i = 0; i < 200; i++) client.ws.send(`frame-${i}`);
    client.ws.send(Buffer.from([0, 255]));
    client.ws.send("last");
    // 原生 ping/pong 确认前面的帧已到中继，再连数据通道。
    const pong = once(client.ws, "pong");
    client.ws.ping();
    await pong;

    const data = await open("server", route);
    const expected = Array.from({ length: 198 }, (_, i) => text(`frame-${i + 2}`));
    await vi.waitFor(() =>
      expect(data.frames).toEqual([...expected, binary([0, 255]), text("last")]),
    );
    const replacement = await open("server", route);
    await expect(data.closed).resolves.toEqual([1008, "Replaced by new connection"]);
    second.ws.send("实时转发");
    replacement.ws.send(Buffer.from([7, 0, 255]));
    replacement.ws.send("给同组");
    await vi.waitFor(() => {
      expect(replacement.frames).toEqual([text("实时转发")]);
      expect(client.frames).toEqual([binary([7, 0, 255]), text("给同组")]);
      expect(second.frames).toEqual(client.frames);
    });
    expect(wrongGroup.frames).toEqual([]);
  });

  it("v2 最后一个客户端离开才关闭数据通道；数据通道中断则关闭整组客户端", async () => {
    const { open } = await start();
    const route = { v: "2", connectionId: "shared" };
    const control = await open("server", { v: "2" });
    const first = await open("client", route);
    const last = await open("client", route);
    const data = await open("server", route);
    first.ws.close();
    await first.closed;
    last.ws.send("剩下的客户端仍可发送");
    await vi.waitFor(() => expect(data.frames).toEqual([text("剩下的客户端仍可发送")]));
    expect(control.frames).toHaveLength(3);
    last.ws.close();
    await expect(data.closed).resolves.toEqual([1001, "Client disconnected"]);
    await vi.waitFor(() =>
      expect(control.frames[3]).toEqual(text('{"type":"disconnected","connectionId":"shared"}')),
    );

    const rejoined = await open("client", route);
    const another = await open("client", route);
    const reopenedData = await open("server", route);
    reopenedData.ws.close();
    await expect(Promise.all([rejoined.closed, another.closed])).resolves.toEqual([
      [1012, "Server disconnected"],
      [1012, "Server disconnected"],
    ]);
  });

  it("v2 等不到数据通道时先重发 sync，再关闭无响应的控制通道", async () => {
    const { open } = await start({ nudgeInitialDelayMs: 20, nudgeSecondDelayMs: 20 });
    const control = await open("server", { v: "2" });
    const client = await open("client", { v: "2", connectionId: "waiting" });
    await expect(control.closed).resolves.toEqual([1011, "Control unresponsive"]);
    expect(control.frames).toEqual([
      text('{"type":"sync","connectionIds":[]}'),
      text('{"type":"connected","connectionId":"waiting"}'),
      text('{"type":"sync","connectionIds":["waiting"]}'),
    ]);
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
  });

  it("v2 数据通道接入或最后一个客户端离开后，取消挂起的检测", async () => {
    const { open } = await start();
    const control = await open("server", { v: "2" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const route = { v: "2", connectionId: "ready" };
      await open("client", route);
      expect(vi.getTimerCount()).toBe(1);
      await open("server", route);
      expect(vi.getTimerCount()).toBe(0);

      const waiting = await open("client", { v: "2", connectionId: "waiting" });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(vi.getTimerCount()).toBe(1);
      const disconnected = new Promise<void>((resolve) => {
        const listener = (data: Buffer) => {
          if (data.toString() !== '{"type":"disconnected","connectionId":"waiting"}') return;
          control.ws.off("message", listener);
          resolve();
        };
        control.ws.on("message", listener);
      });
      waiting.ws.close();
      await Promise.all([disconnected, waiting.closed]);
      expect(vi.getTimerCount()).toBe(0);
      expect(control.ws.readyState).toBe(WebSocket.OPEN);
    } finally {
      vi.useRealTimers();
    }
  });

  it("v2 清除已离开的客户端缓冲；close 停止监听并关闭全部 WebSocket", async () => {
    const { active, open } = await start();
    const route = { v: "2", connectionId: "reused" };
    const client = await open("client", route);
    client.ws.send("旧帧不能发送给新连接");
    client.ws.close();
    await client.closed;

    const data = await open("server", route);
    const rejoined = await open("client", route);
    const waiting = await open("client", { ...route, connectionId: "pending" });
    rejoined.ws.send("只收到新帧");
    await vi.waitFor(() => expect(data.frames).toEqual([text("只收到新帧")]));
    await active.close();
    for (const peer of [data, rejoined, waiting]) {
      await expect(peer.closed).resolves.toEqual([1001, "Relay shutting down"]);
    }
    expect(active.wss.clients.size).toBe(0);
    expect(active.address()).toBeNull();
  });

  it("按配置拒收超限 WebSocket 消息", async () => {
    const logger = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { open } = await start({ maxPayloadBytes: 8 });
      const client = await open("client");
      client.ws.send(Buffer.alloc(9));
      await expect(client.closed).resolves.toEqual([1009, ""]);
      expect(logger).toHaveBeenCalledWith("Relay WebSocket error:", expect.any(Error));
    } finally {
      logger.mockRestore();
    }
  });

  it.each(["1", "2"])("v%s 完成 NaCl 握手，双向收发文本和二进制密文", async (v) => {
    const { connect } = await start();
    const route = { v, connectionId: "encrypted" };
    const keyPair = generateKeyPair();
    const daemon = connect("server", route);
    const daemonFrames: boolean[] = [];
    const clientFrames: boolean[] = [];
    const daemonReceived: Array<string | ArrayBuffer> = [];
    const clientReceived: Array<string | ArrayBuffer> = [];
    const onError = vi.fn();
    const daemonChannel = createDaemonChannel(useTransport(daemon.ws, daemonFrames), keyPair, {
      onmessage: (data) => daemonReceived.push(data),
      onerror: onError,
    });
    await daemon.opened;
    const client = connect("client", route);
    const transport = useTransport(client.ws, clientFrames);
    await client.opened;
    const clientChannel = await createClientChannel(transport, exportPublicKey(keyPair.publicKey), {
      onmessage: (data) => clientReceived.push(data),
      onerror: onError,
    });
    const daemonCipher = await daemonChannel;
    await vi.waitFor(() => expect(clientChannel.isOpen()).toBe(true));
    const clientBytes = Uint8Array.of(0, 127, 255).buffer;
    const daemonBytes = Uint8Array.of(3, 0, 128).buffer;
    await clientChannel.send("客户端明文");
    await clientChannel.send(clientBytes);
    await daemonCipher.send("守护进程明文");
    await daemonCipher.send(daemonBytes);
    await vi.waitFor(() => {
      expect(daemonReceived).toEqual(["客户端明文", clientBytes]);
      expect(clientReceived).toEqual(["守护进程明文", daemonBytes]);
    });
    expect(daemonFrames).toEqual([false, false, true]);
    expect(clientFrames).toEqual([false, false, true]);
    expect(onError).not.toHaveBeenCalled();
  });
});
