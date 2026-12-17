import type { IncomingMessage, Server as HttpServer } from "node:http";
import { Server, type Socket } from "socket.io";
import { config } from "../config.js";
import { SessionService, toPublic } from "../services/sessionService.js";

const roomName = (roomId: string) => `room:${roomId}`;

/** Per-connection event budget. Normal use is ~2 events per 10 s (heartbeats); going over disconnects the socket. */
export const SOCKET_EVENTS_PER_WINDOW = 40;
const EVENT_WINDOW_MS = 10_000;

export function attachRealtime(http: HttpServer, svc: SessionService, origins: string[], clientIp: (req: IncomingMessage) => string) {
  const io = new Server(http, {
    cors: { origin: origins, methods: ["GET", "POST"] },
    path: "/socket.io",
    pingInterval: 10_000, // detect dead connections faster than the 25s default
    pingTimeout: 5_000,
  });

  async function snapshot(roomId = config.roomId) {
    const list = await svc.list(roomId);
    return { participants: list.map(toPublic), count: list.length, serverNow: Date.now() };
  }
  const broadcastCount = async () => {
    const snap = await snapshot();
    io.to(roomName(config.roomId)).emit("room:count", { count: snap.count });
  };

  svc.on("joined", (p) => { io.to(roomName(config.roomId)).emit("participant:joined", p); void broadcastCount(); });
  svc.on("updated", (p) => io.to(roomName(config.roomId)).emit("participant:updated", p));
  svc.on("left", (sessionId: string, reason: string) => {
    io.to(roomName(config.roomId)).emit("participant:left", { sessionId, reason });
    io.to(`session:${sessionId}`).emit("session:ended", { reason });
    void broadcastCount();
  });

  // Cap open connections per visitor IP so one machine can't exhaust the server.
  const perIp = new Map<string, number>();
  io.use((socket, next) => {
    const ip = clientIp(socket.request);
    const n = perIp.get(ip) ?? 0;
    if (n >= config.maxSocketsPerIp) return next(new Error("Too many connections from your network"));
    perIp.set(ip, n + 1);
    // The transport's close fires even when a client drops mid-handshake (socket "disconnect" would not).
    socket.conn.once("close", () => {
      const left = (perIp.get(ip) ?? 1) - 1;
      if (left > 0) perIp.set(ip, left); else perIp.delete(ip);
    });
    next();
  });

  io.on("connection", (socket: Socket) => {
    let sessionId: string | null = null;

    let windowStart = Date.now(), events = 0;
    socket.use((_packet, next) => {
      const t = Date.now();
      if (t - windowStart > EVENT_WINDOW_MS) { windowStart = t; events = 0; }
      if (++events > SOCKET_EVENTS_PER_WINDOW) { socket.disconnect(true); return; }
      next();
    });

    // Spectators (not yet joined) receive room state so the landing page shows who's studying.
    socket.on("spectate", async (ack?: (r: unknown) => void) => {
      socket.join(roomName(config.roomId));
      ack?.(await snapshot());
    });

    // Diagram step 8: open socket, emit join with sessionId.
    // The private key proves this browser created the session (sessionIds are public).
    socket.on("join", async (payload: { sessionId?: string; key?: string }, ack?: (r: unknown) => void) => {
      const owned = await svc.verify(payload?.sessionId, payload?.key);
      const s = owned ? await svc.attach(owned.sessionId) : null;
      if (!s) return ack?.({ ok: false, error: "Session not found or expired" });
      if (sessionId && sessionId !== s.sessionId) void svc.detach(sessionId); // one session per socket
      sessionId = s.sessionId;
      socket.join(roomName(s.roomId));
      socket.join(`session:${s.sessionId}`);
      ack?.({ ok: true, ...(await snapshot(s.roomId)) });
    });

    socket.on("media:state", async (p: { state?: string }) => {
      if (!sessionId) return;
      if (p?.state === "publishing" || p?.state === "error") await svc.setMediaState(sessionId, p.state);
    });

    // Every ~5s: update lastHeartbeat and clear any pending grace timer.
    socket.on("heartbeat", async (ack?: (r: unknown) => void) => {
      if (!sessionId) return ack?.({ ok: false });
      const s = await svc.heartbeat(sessionId);
      ack?.({ ok: Boolean(s), serverNow: Date.now() });
    });

    socket.on("leave", async () => { if (sessionId) await svc.end(sessionId, "leave"); sessionId = null; });

    socket.on("disconnect", () => {
      if (sessionId) void svc.detach(sessionId);
    });
  });

  return io;
}
