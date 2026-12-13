import { randomUUID } from "node:crypto";
import { createServer, STATUS_CODES } from "node:http";
import type { Duplex } from "node:stream";
import { promisify } from "node:util";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import type { ConnectionRole } from "./types.js";

export interface NodeRelayServerOptions {
  host?: string;
  port?: number;
  maxPayloadBytes?: number;
  nudgeInitialDelayMs?: number;
  nudgeSecondDelayMs?: number;
}

interface V1Room {
  version: "1";
  sockets: Map<ConnectionRole, WebSocket>;
}

interface PendingFrame {
  data: RawData;
  binary: boolean;
}

interface ClientGroup {
  sockets: Set<WebSocket>;
  pendingFrames: PendingFrame[];
  timers: Set<NodeJS.Timeout>;
}

interface V2Room {
  version: "2";
  control?: WebSocket;
  data: Map<string, WebSocket>;
  clients: Map<string, ClientGroup>;
}

type Room = V1Room | V2Room;
type ControlMessage =
  | { type: "sync"; connectionIds: string[] }
  | { type: "connected" | "disconnected"; connectionId: string }
  | { type: "pong"; ts: number };

const MAX_PENDING_FRAMES = 200;
const REPLACED = "Replaced by new connection";

function requestUrl(target: string | undefined): URL {
  // 请求目标只参与路径匹配，不允许它改变解析所用的主机名。
  return new URL(`http://localhost/${target?.replace(/^\//, "") ?? ""}`);
}

function rejectUpgrade(socket: Duplex, status: number, body: string): void {
  socket.end(
    `HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\n` +
      "Connection: close\r\nContent-Type: text/plain; charset=utf-8\r\n" +
      `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
}

function forward(target: WebSocket | undefined, data: RawData, binary: boolean): void {
  if (target?.readyState !== WebSocket.OPEN) return;
  target.send(data, { binary }, (error) => {
    if (error) console.error("Relay frame forwarding failed:", error);
  });
}

function notifyControl(room: V2Room, message: ControlMessage): void {
  const control = room.control;
  if (control?.readyState !== WebSocket.OPEN) return;
  control.send(JSON.stringify(message), (error) => {
    if (!error) return;
    console.error("Relay control send failed:", error);
    control.close(1011, "Control send failed");
  });
}

function sync(room: V2Room): void {
  notifyControl(room, { type: "sync", connectionIds: [...room.clients.keys()] });
}

function isLegacyPing(data: RawData): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data.toString());
  } catch (error) {
    // 控制通道只处理旧版 JSON ping，其余负载直接忽略。
    if (error instanceof SyntaxError) return false;
    throw error;
  }
  return (
    typeof parsed === "object" && parsed !== null && "type" in parsed && parsed.type === "ping"
  );
}

function clearNudges(group: ClientGroup): void {
  for (const timer of group.timers) clearTimeout(timer);
  group.timers.clear();
}

export function createNodeRelayServer({
  host = "127.0.0.1",
  port = 8787,
  maxPayloadBytes = 16 * 1024 * 1024,
  nudgeInitialDelayMs = 10_000,
  nudgeSecondDelayMs = 5_000,
}: NodeRelayServerOptions = {}) {
  const rooms = new Map<string, Room>();
  let startup: Promise<void> | undefined;
  let shutdown: Promise<void> | undefined;
  const wss = new WebSocketServer({ noServer: true, maxPayload: maxPayloadBytes });
  const server = createServer((request, response) => {
    const { pathname } = requestUrl(request.url);
    if (request.method === "GET" && pathname === "/health") {
      response.writeHead(200, { "Content-Type": "application/json" }).end('{"status":"ok"}');
    } else if (request.method === "GET" && pathname === "/ws") {
      response.writeHead(426).end("Expected WebSocket upgrade");
    } else {
      response.writeHead(404).end("Not found");
    }
  });

  function startNudge(room: V2Room, connectionId: string, group: ClientGroup): void {
    if (room.data.has(connectionId)) return;
    const initial = setTimeout(() => {
      group.timers.delete(initial);
      sync(room);
      const second = setTimeout(() => {
        group.timers.delete(second);
        room.control?.close(1011, "Control unresponsive");
      }, nudgeSecondDelayMs);
      group.timers.add(second);
    }, nudgeInitialDelayMs);
    group.timers.add(initial);
  }

  function attachClient(room: V2Room, ws: WebSocket, connectionId: string): void {
    const group = room.clients.get(connectionId) ?? {
      sockets: new Set<WebSocket>(),
      pendingFrames: [],
      timers: new Set<NodeJS.Timeout>(),
    };
    room.clients.set(connectionId, group);
    group.sockets.add(ws);
    ws.on("message", (data, binary) => {
      const target = room.data.get(connectionId);
      if (target?.readyState === WebSocket.OPEN) {
        forward(target, data, binary);
        return;
      }
      if (group.pendingFrames.length === MAX_PENDING_FRAMES) group.pendingFrames.shift();
      group.pendingFrames.push({ data, binary });
    });
    ws.once("close", () => {
      group.sockets.delete(ws);
      if (group.sockets.size > 0) return;
      room.clients.delete(connectionId);
      clearNudges(group);
      const data = room.data.get(connectionId);
      // 先解除路由，避免旧数据通道的关闭事件切断刚连上的新客户端。
      room.data.delete(connectionId);
      data?.close(1001, "Client disconnected");
      notifyControl(room, { type: "disconnected", connectionId });
    });
    notifyControl(room, { type: "connected", connectionId });
    startNudge(room, connectionId, group);
  }

  function attachV2(room: V2Room, ws: WebSocket, role: ConnectionRole, connectionId: string): void {
    if (role === "client") {
      attachClient(room, ws, connectionId || `conn_${randomUUID().replace(/-/g, "").slice(0, 16)}`);
      return;
    }
    if (!connectionId) {
      room.control?.close(1008, REPLACED);
      room.control = ws;
      ws.on("message", (data, binary) => {
        if (room.control === ws && !binary && isLegacyPing(data)) {
          notifyControl(room, { type: "pong", ts: Date.now() });
        }
      });
      ws.once("close", () => {
        if (room.control === ws) room.control = undefined;
      });
      sync(room);
      return;
    }
    room.data.get(connectionId)?.close(1008, REPLACED);
    room.data.set(connectionId, ws);
    ws.on("message", (data, binary) => {
      if (room.data.get(connectionId) !== ws) return;
      const group = room.clients.get(connectionId);
      if (!group) return;
      for (const client of group.sockets) forward(client, data, binary);
    });
    ws.once("close", () => {
      if (room.data.get(connectionId) !== ws) return;
      room.data.delete(connectionId);
      const group = room.clients.get(connectionId);
      if (!group) return;
      for (const client of group.sockets) client.close(1012, "Server disconnected");
    });
    const group = room.clients.get(connectionId);
    if (group) {
      clearNudges(group);
      for (const { data, binary } of group.pendingFrames) forward(ws, data, binary);
      group.pendingFrames.length = 0;
    }
  }

  server.on("upgrade", (request, socket, head) => {
    const { pathname, searchParams } = requestUrl(request.url);
    if (pathname !== "/ws") return rejectUpgrade(socket, 404, "Not found");
    const serverId = searchParams.get("serverId");
    if (!serverId) return rejectUpgrade(socket, 400, "Missing serverId parameter");
    const version = searchParams.get("v")?.trim() || "1";
    if (version !== "1" && version !== "2") {
      return rejectUpgrade(socket, 400, "Invalid v parameter (expected 1 or 2)");
    }
    const role = searchParams.get("role");
    if (role !== "server" && role !== "client") {
      return rejectUpgrade(socket, 400, "Missing or invalid role parameter");
    }
    if (shutdown) return rejectUpgrade(socket, 503, "Relay is shutting down");
    const connectionId = searchParams.get("connectionId")?.trim() ?? "";
    const key = `relay-v${version}:${serverId}`;
    wss.handleUpgrade(request, socket, head, (ws) => {
      let room = rooms.get(key);
      if (!room) {
        room =
          version === "1"
            ? { version, sockets: new Map() }
            : { version, data: new Map(), clients: new Map() };
        rooms.set(key, room);
      }
      ws.on("error", (error) => console.error("Relay WebSocket error:", error));
      if (room.version === "1") {
        const { sockets } = room;
        sockets.get(role)?.close(1008, REPLACED);
        sockets.set(role, ws);
        const targetRole = role === "server" ? "client" : "server";
        ws.on("message", (data, binary) => {
          if (sockets.get(role) === ws) forward(sockets.get(targetRole), data, binary);
        });
        ws.once("close", () => {
          if (sockets.get(role) === ws) sockets.delete(role);
          if (sockets.size === 0 && rooms.get(key) === room) rooms.delete(key);
        });
      } else {
        const v2 = room;
        attachV2(v2, ws, role, connectionId);
        ws.once("close", () => {
          if (!v2.control && v2.data.size === 0 && v2.clients.size === 0 && rooms.get(key) === v2) {
            rooms.delete(key);
          }
        });
      }
    });
  });

  function listen(): Promise<void> {
    if (shutdown) return Promise.reject(new Error("Relay server is closed"));
    startup ??= new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ host, port }, () => {
        server.off("error", reject);
        resolve();
      });
    });
    return startup;
  }

  async function stop(): Promise<void> {
    for (const room of rooms.values()) {
      if (room.version === "2") for (const group of room.clients.values()) clearNudges(group);
    }
    const websocketClosed = promisify(wss.close.bind(wss))();
    for (const ws of wss.clients) ws.close(1001, "Relay shutting down");
    const httpClosed = server.listening ? promisify(server.close.bind(server))() : undefined;
    server.closeAllConnections();
    await Promise.all([websocketClosed, httpClosed]);
    rooms.clear();
  }

  function close(): Promise<void> {
    shutdown ??= startup ? startup.then(stop, stop) : Promise.resolve().then(stop);
    return shutdown;
  }

  return { server, wss, listen, close, address: () => server.address() };
}
