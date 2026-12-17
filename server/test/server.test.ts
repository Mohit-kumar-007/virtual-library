import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { io as ioc, type Socket } from "socket.io-client";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/app.js";
import { MemoryStore } from "../src/redis/store.js";
import { SessionService } from "../src/services/sessionService.js";
import { config } from "../src/config.js";

const store = new MemoryStore();
const { app, http, svc, io } = createApp(store);
let url = "";
const sockets: Socket[] = [];
const connect = () => { const s = ioc(url, { transports: ["websocket"], forceNew: true }); sockets.push(s); return s; };
const emitAck = <T = any>(s: Socket, ev: string, payload?: unknown) =>
  new Promise<T>((res) => (payload === undefined ? s.emit(ev, res) : s.emit(ev, payload, res)));
const once = <T = any>(s: Socket, ev: string) => new Promise<T>((res) => s.once(ev, res));
const body = { name: "Mohit", title: "CSE Student", description: "Learning FastAPI" };
type Created = { sessionId: string; key: string; joinedAt: number };
const leave = (c: Pick<Created, "sessionId" | "key">) => request(http).post(`/api/sessions/${c.sessionId}/leave`).send({ key: c.key });
const create = (ip: string) => request(http).post("/api/sessions").set("X-Forwarded-For", ip).send(body);
const connectAs = (ip: string) => { const s = ioc(url, { transports: ["websocket"], forceNew: true, extraHeaders: { "x-forwarded-for": ip } }); sockets.push(s); return s; };

beforeAll(async () => {
  config.graceSeconds = 1;
  // Tests must not depend on a developer's real server/.env: start with no LiveKit configured (mock media).
  Object.assign(config.livekit, { url: "", apiKey: "", apiSecret: "" });
  config.allowMockMedia = true;
  await new Promise<void>((r) => http.listen(0, r));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});
afterAll(async () => { sockets.forEach((s) => s.close()); svc.stop(); io.close(); http.close(); });

describe("REST", () => {
  it("validates join input", async () => {
    const r = await request(http).post("/api/sessions").send({ name: "", title: "x", description: "y".repeat(161) });
    expect(r.status).toBe(400);
    expect(r.body.fields.name).toBeTruthy();
    expect(r.body.fields.description).toMatch(/160/);
  });
  it("creates session, issues mock media token, hides pending from public list", async () => {
    const r = await request(http).post("/api/sessions").send(body);
    expect(r.status).toBe(201);
    expect(r.body.sessionId).toBeTruthy();
    const t = await request(http).post(`/api/sessions/${r.body.sessionId}/media-token`).send({ key: r.body.key });
    expect(t.body.mock).toBe(true);
    const p = await request(http).get(`/api/rooms/${config.roomId}/participants`);
    expect(p.body.participants.find((x: any) => x.sessionId === r.body.sessionId)).toBeUndefined();
    await leave(r.body);
  });
  it("404s media token for unknown session; leave is idempotent", async () => {
    expect((await request(http).post("/api/sessions/nope/media-token")).status).toBe(404);
    expect((await request(http).post("/api/sessions/nope/leave")).status).toBe(200);
  });
  it("admin removal requires token", async () => {
    expect((await request(http).delete("/api/admin/sessions/x")).status).toBe(401);
  });
});

describe("realtime lifecycle", () => {
  it("join → broadcast → heartbeat → leave", async () => {
    const watcher = connect();
    await emitAck(watcher, "spectate");
    const { body: s } = await request(http).post("/api/sessions").send(body);
    const me = connect();
    const joinedP = once(watcher, "participant:joined");
    const j = await emitAck(me, "join", { sessionId: s.sessionId, key: s.key });
    expect(j.ok).toBe(true);
    me.emit("media:state", { state: "publishing" });
    const joined = await joinedP;
    expect(joined.displayName).toBe("Mohit");
    expect(joined.joinedAt).toBe(s.joinedAt);
    expect((await emitAck(me, "heartbeat")).ok).toBe(true);
    const count = (await request(http).get(`/api/rooms/${config.roomId}`)).body.activeCount;
    expect(count).toBe(1);
    const leftP = once(watcher, "participant:left");
    await leave(s);
    expect((await leftP).sessionId).toBe(s.sessionId);
    expect((await request(http).get(`/api/rooms/${config.roomId}`)).body.activeCount).toBe(0);
  });

  it("reconnect within grace keeps session; expiry removes it", async () => {
    const watcher = connect();
    await emitAck(watcher, "spectate");
    const { body: s } = await request(http).post("/api/sessions").send(body);
    let me = connect();
    await emitAck(me, "join", { sessionId: s.sessionId, key: s.key });
    me.emit("media:state", { state: "publishing" });
    await once(watcher, "participant:joined");

    me.close(); // network drop
    const upd = await once(watcher, "participant:updated");
    expect(upd.connectionState).toBe("reconnecting");
    me = connect();
    expect((await emitAck(me, "join", { sessionId: s.sessionId, key: s.key })).ok).toBe(true);
    await new Promise((r) => setTimeout(r, 1300)); // longer than grace
    expect((await svc.get(s.sessionId))?.connectionState).toBe("connected");

    const leftP = once(watcher, "participant:left");
    me.close();
    const left = await leftP;
    expect(left.reason).toBe("grace-expired");
  });

  it("sweeps stale sessions that never heartbeat", async () => {
    const { body: s } = await request(http).post("/api/sessions").send(body);
    await store.patch(s.sessionId, { lastHeartbeat: Date.now() - 60_000 });
    await svc.sweepStale();
    expect(await svc.get(s.sessionId)).toBeNull();
  });

  it("rejects join with bad session", async () => {
    expect((await emitAck(connect(), "join", { sessionId: "bad" })).ok).toBe(false);
  });
});

describe("silent network loss", () => {
  it("flags overdue heartbeats as reconnecting, then recovers on heartbeat", async () => {
    config.graceSeconds = 10;
    const { body: s } = await request(http).post("/api/sessions").send(body);
    await svc.setMediaState(s.sessionId, "publishing");
    await store.patch(s.sessionId, { lastHeartbeat: Date.now() - 6_000 });
    await svc.sweepStale();
    expect((await svc.get(s.sessionId))?.connectionState).toBe("reconnecting");
    await svc.heartbeat(s.sessionId);
    expect((await svc.get(s.sessionId))?.connectionState).toBe("connected");
    await svc.end(s.sessionId);
    config.graceSeconds = 1;
  });
});

describe("silent user is always shown as reconnecting before being dropped", () => {
  // With a short grace, a sweep interval that is too coarse can skip the "reconnecting" state entirely (flag at grace/2, remove at grace).
  it.each([0, 1000, 2500, 3500, 4900])("grace 6s, user goes silent %i ms into a sweep cycle", async (phase) => {
    vi.useFakeTimers();
    const saved = config.graceSeconds; config.graceSeconds = 6;
    const local = new SessionService(new MemoryStore());
    try {
      local.startSweeper(); // default interval follows the grace period
      await vi.advanceTimersByTimeAsync(phase);
      const { session: s } = await local.create({ name: "Silent", title: "t", description: "d" });
      await local.setMediaState(s.sessionId, "publishing"); // visible to others, then no more heartbeats
      let sawReconnecting = false, gone = false;
      for (let t = 0; t < 15000 && !gone; t += 100) {
        await vi.advanceTimersByTimeAsync(100);
        const cur = await local.get(s.sessionId);
        if (!cur) gone = true; else if (cur.connectionState === "reconnecting") sawReconnecting = true;
      }
      expect(gone).toBe(true);
      expect(sawReconnecting).toBe(true);
    } finally { local.stop(); config.graceSeconds = saved; vi.useRealTimers(); }
  });
});

describe("capacity", () => {
  it("turns away the next user when the room is full, then admits one after someone leaves", async () => {
    const saved = config.roomCapacity, ids: Created[] = [];
    const join = (ip: string) => request(http).post("/api/sessions").set("X-Forwarded-For", ip).send(body);
    config.roomCapacity = (await store.list(config.roomId)).length + 2;
    try {
      for (const ip of ["203.0.113.1", "203.0.113.2"]) { const r = await join(ip); expect(r.status).toBe(201); ids.push(r.body); }
      const full = await join("203.0.113.3");
      expect(full.status).toBe(503);
      expect(full.body.error).toMatch(/full/i);
      await leave(ids[0]);
      const again = await join("203.0.113.4");
      expect(again.status).toBe(201); ids.push(again.body);
    } finally {
      config.roomCapacity = saved;
      for (const c of ids) await leave(c);
    }
  });
});

describe("rate limit identity behind proxies", () => {
  const attempts = config.joinRateLimitPerMin + 2;
  const run = async (hops: number, chain: (i: number) => string) => {
    app.set("trust proxy", hops);
    const statuses: number[] = [], ids: Created[] = [];
    try {
      for (let i = 1; i <= attempts; i++) {
        const r = await request(http).post("/api/sessions").set("X-Forwarded-For", chain(i)).send(body);
        statuses.push(r.status); if (r.status === 201) ids.push(r.body);
      }
    } finally {
      app.set("trust proxy", config.trustProxy);
      for (const c of ids) await leave(c);
    }
    return statuses;
  };
  it("counts each visitor separately when TRUST_PROXY matches the chain (Caddy -> Nginx -> API)", async () => {
    expect((await run(2, (i) => `198.51.100.${i}, 172.30.0.9`)).every((s) => s === 201)).toBe(true);
  });
  it("shows the bug it prevents: trusting one hop behind two proxies makes everyone share one limit", async () => {
    const statuses = await run(1, (i) => `192.0.2.${i}, 172.30.0.8`);
    expect(statuses[statuses.length - 1]).toBe(429);
  });
});

describe("session ownership (anti-hijack)", () => {
  const publish = async (c: Created, ip: string) => {
    const me = connectAs(ip);
    expect((await emitAck(me, "join", { sessionId: c.sessionId, key: c.key })).ok).toBe(true);
    me.emit("media:state", { state: "publishing" });
    for (let i = 0; i < 50 && (await svc.get(c.sessionId))?.mediaState !== "publishing"; i++) await new Promise((r) => setTimeout(r, 10));
    return me;
  };

  it("never exposes the private key in the public list or broadcasts", async () => {
    const watcher = connectAs("198.18.0.1");
    await emitAck(watcher, "spectate");
    const victim: Created = (await create("198.18.0.2")).body;
    expect(victim.key).toHaveLength(32);
    const joinedP = once(watcher, "participant:joined");
    await publish(victim, "198.18.0.2");
    const joined = await joinedP;
    const list = (await request(http).get(`/api/rooms/${config.roomId}/participants`)).body.participants;
    const pub = list.find((x: any) => x.sessionId === victim.sessionId);
    for (const view of [joined, pub]) {
      expect(view).toBeTruthy();
      expect(JSON.stringify(view)).not.toContain(victim.key);
      expect(view).not.toHaveProperty("keyHash");
      expect(view).not.toHaveProperty("ipKey");
    }
    await leave(victim);
  });

  it("someone who only knows the public sessionId can't kick, impersonate or take over the session", async () => {
    const victim: Created = (await create("198.18.0.3")).body;
    await publish(victim, "198.18.0.3");
    const id = victim.sessionId;
    // kick via REST
    expect((await request(http).post(`/api/sessions/${id}/leave`)).status).toBe(403);
    expect((await request(http).post(`/api/sessions/${id}/leave`).send({ key: "x".repeat(32) })).status).toBe(403);
    // grab a video token as them
    expect((await request(http).post(`/api/sessions/${id}/media-token`)).status).toBe(403);
    expect((await request(http).post(`/api/sessions/${id}/media-token`).send({ key: { $ne: "" } })).status).toBe(403);
    // attach a socket as them (would let the attacker leave/heartbeat for them)
    const attacker = connectAs("198.18.0.99");
    expect((await emitAck(attacker, "join", { sessionId: id })).ok).toBe(false);
    expect((await emitAck(attacker, "join", { sessionId: id, key: "wrong" })).ok).toBe(false);
    attacker.emit("leave");
    await new Promise((r) => setTimeout(r, 50));
    expect(await svc.get(id)).not.toBeNull();
    // the real owner still can
    expect((await request(http).post(`/api/sessions/${id}/media-token`).send({ key: victim.key })).status).toBe(200);
    expect((await leave(victim)).status).toBe(200);
    expect(await svc.get(id)).toBeNull();
  });
});

describe("abuse limits", () => {
  it("caps active sessions per visitor IP", async () => {
    const saved = config.maxSessionsPerIp; config.maxSessionsPerIp = 2;
    const made: Created[] = [];
    try {
      for (let i = 0; i < 2; i++) { const r = await create("198.18.1.1"); expect(r.status).toBe(201); made.push(r.body); }
      const third = await create("198.18.1.1");
      expect(third.status).toBe(429);
      expect(third.body.error).toMatch(/network/i);
      expect((await create("198.18.1.2")).status).toBe(201); // other visitors unaffected
      await leave(made.shift()!);
      const again = await create("198.18.1.1");
      expect(again.status).toBe(201); made.push(again.body);
    } finally {
      config.maxSessionsPerIp = saved;
      for (const c of made) await leave(c);
      for (const s of await store.list(config.roomId)) await svc.end(s.sessionId);
    }
  });

  it("removes sessions that never turn on a camera, keeps real ones", async () => {
    const { PENDING_TIMEOUT_MS } = await import("../src/services/sessionService.js");
    const ghost: Created = (await create("198.18.2.1")).body;
    const real: Created = (await create("198.18.2.2")).body;
    await svc.setMediaState(real.sessionId, "publishing");
    const old = Date.now() - PENDING_TIMEOUT_MS - 1000;
    await store.patch(ghost.sessionId, { joinedAt: old });
    await store.patch(real.sessionId, { joinedAt: old });
    await svc.sweepStale();
    expect(await svc.get(ghost.sessionId)).toBeNull();
    expect(await svc.get(real.sessionId)).not.toBeNull();
    await leave(real);
  });

  it("caps socket connections per visitor IP", async () => {
    const saved = config.maxSocketsPerIp; config.maxSocketsPerIp = 2;
    try {
      const ok = [connectAs("198.18.3.1"), connectAs("198.18.3.1")];
      await Promise.all(ok.map((s) => once(s, "connect")));
      const third = connectAs("198.18.3.1");
      const err = await once<Error>(third, "connect_error");
      expect(err.message).toMatch(/too many/i);
      third.close();
      const other = connectAs("198.18.3.2");
      await once(other, "connect");
      ok[0].close(); // frees a slot
      await new Promise((r) => setTimeout(r, 100));
      const retry = connectAs("198.18.3.1");
      await once(retry, "connect");
    } finally { config.maxSocketsPerIp = saved; }
  });

  it("disconnects a socket that floods events", async () => {
    const { SOCKET_EVENTS_PER_WINDOW } = await import("../src/realtime/socket.js");
    const s = connectAs("198.18.4.1");
    await once(s, "connect");
    const gone = once<string>(s, "disconnect");
    for (let i = 0; i <= SOCKET_EVENTS_PER_WINDOW + 5; i++) s.emit("heartbeat");
    expect(await gone).toBe("io server disconnect");
  });

  it("a normal heartbeat rate is not throttled", async () => {
    const s = connectAs("198.18.4.2");
    await once(s, "connect");
    for (let i = 0; i < 10; i++) expect((await emitAck(s, "heartbeat")).ok).toBe(false); // not joined, but answered
    expect(s.connected).toBe(true);
  });
});

describe("moderation", () => {
  it("admin removal works only with the exact token", async () => {
    const saved = config.adminToken; config.adminToken = "a-long-random-admin-token";
    try {
      const c: Created = (await create("198.18.5.1")).body;
      const del = (auth: string) => request(http).delete(`/api/admin/sessions/${c.sessionId}`).set("Authorization", auth);
      expect((await del("Bearer a-long-random-admin-toke")).status).toBe(401);
      expect((await del("Bearer a-long-random-admin-tokenX")).status).toBe(401);
      expect((await del("a-long-random-admin-token")).status).toBe(401);
      expect((await del("Bearer a-long-random-admin-token")).status).toBe(200);
      expect(await svc.get(c.sessionId)).toBeNull();
    } finally { config.adminToken = saved; }
  });

  it("posts a report to the moderator webhook without pinging everyone", async () => {
    const savedUrl = config.reportWebhookUrl; config.reportWebhookUrl = "https://hooks.example.test/report";
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const c: Created = (await request(http).post("/api/sessions").set("X-Forwarded-For", "198.18.6.1").send({ ...body, name: "@everyone" })).body;
      expect((await request(http).post(`/api/sessions/${c.sessionId}/report`).set("X-Forwarded-For", "198.18.6.2").send({ reason: "rude" })).status).toBe(200);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      const [calledUrl, init] = fetchMock.mock.calls[0];
      expect(calledUrl).toBe("https://hooks.example.test/report");
      const sent = JSON.parse(String(init!.body));
      expect(sent.content).toContain(c.sessionId);
      expect(sent.content).not.toContain("@everyone");
      expect(sent.content).toContain("rude");
      expect(sent.content).not.toContain(c.key);
      expect(sent.allowed_mentions).toEqual({ parse: [] });
      await leave(c);
    } finally { config.reportWebhookUrl = savedUrl; vi.unstubAllGlobals(); }
  });

  it("a failing webhook doesn't break reporting", async () => {
    const savedUrl = config.reportWebhookUrl; config.reportWebhookUrl = "https://hooks.example.test/down";
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network down"); }));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const c: Created = (await create("198.18.7.1")).body;
      expect((await request(http).post(`/api/sessions/${c.sessionId}/report`).set("X-Forwarded-For", "198.18.7.2")).status).toBe(200);
      await vi.waitFor(() => expect(err).toHaveBeenCalled());
      await leave(c);
    } finally { config.reportWebhookUrl = savedUrl; vi.unstubAllGlobals(); err.mockRestore(); }
  });
});

describe("visitor grouping and alert text", () => {
  it("groups an IPv6 /64 as one visitor, keeps IPv4 separate", async () => {
    const { ipBucket, ipKeyOf } = await import("../src/services/secrets.js");
    expect(ipBucket("2001:db8:1:2:aaaa::1")).toBe(ipBucket("2001:db8:1:2:ffff:ffff:ffff:ffff"));
    expect(ipBucket("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
    expect(ipBucket("2001:db8:1:3::1")).not.toBe(ipBucket("2001:db8:1:2::1"));
    expect(ipBucket("::ffff:203.0.113.5")).toBe("203.0.113.5");
    expect(ipBucket("::1")).toBe("0:0:0:0::/64");
    expect(ipKeyOf("203.0.113.5")).not.toBe(ipKeyOf("203.0.113.6"));
    expect(ipKeyOf("2001:db8:1:2::a")).toBe(ipKeyOf("2001:db8:1:2::b"));
  });
  it("strips Slack/Discord mention syntax from reported names", async () => {
    const { defang } = await import("../src/services/alerts.js");
    expect(defang("<!channel> @everyone <@U123>")).toBe("!channel everyone U123");
  });
});

describe("rate limiting", () => {
  it("limits session creation", async () => {
    let last = 0;
    for (let i = 0; i < config.joinRateLimitPerMin + 3; i++) last = (await request(http).post("/api/sessions").send(body)).status;
    expect(last).toBe(429);
  });
});


describe("livekit token", () => {
  it("issues a valid camera-only JWT when LiveKit is configured", async () => {
    const { issueMediaToken } = await import("../src/media/livekit.js");
    Object.assign(config.livekit, { url: "wss://x.livekit.cloud", apiKey: "devkey", apiSecret: "a-long-enough-secret-for-hs256-0123456789" });
    const r = await issueMediaToken({ sessionId: "s1", roomId: "main-library", displayName: "A", title: "t", description: "d", joinedAt: 1, lastHeartbeat: 1, connectionState: "connected", mediaState: "pending", keyHash: "", ipKey: "" });
    expect(r.mock).toBe(false);
    const claims = JSON.parse(Buffer.from(r.token!.split(".")[1], "base64url").toString());
    expect(claims.sub).toBe("s1");
    expect(claims.video.canPublishSources).toEqual(["camera"]);
    expect(claims.video.canPublishData).toBe(false);
    Object.assign(config.livekit, { url: "", apiKey: "", apiSecret: "" });
  });
});
