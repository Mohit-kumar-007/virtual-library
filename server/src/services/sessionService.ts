import { nanoid } from "nanoid";
import { EventEmitter } from "node:events";
import { config } from "../config.js";
import type { SessionStore } from "../redis/store.js";
import type { PublicParticipant, Session } from "../types.js";
import type { JoinInput } from "./validation.js";
import { safeEqual, sha256 } from "./secrets.js";

/** A real join publishes its camera within a few seconds; sessions still pending after this are removed. */
export const PENDING_TIMEOUT_MS = 30_000;

export const toPublic = (s: Session): PublicParticipant => ({
  sessionId: s.sessionId, displayName: s.displayName, title: s.title, description: s.description,
  joinedAt: s.joinedAt, connectionState: s.connectionState, mediaState: s.mediaState,
});

export class RoomFullError extends Error {}
export class TooManySessionsError extends Error {}

/**
 * Owns session lifecycle: create, heartbeat, reconnect grace, stale cleanup.
 * Emits: "joined"(PublicParticipant), "left"(sessionId, reason), "updated"(PublicParticipant)
 */
export class SessionService extends EventEmitter {
  private graceTimers = new Map<string, NodeJS.Timeout>();
  private sweeper?: NodeJS.Timeout;

  constructor(private store: SessionStore, private now: () => number = Date.now) { super(); }

  /**
   * A silent session is flagged "reconnecting" at grace/2 and removed at grace. Sweeping every grace/4 (at most 5s)
   * guarantees at least two sweeps fall inside that window, so users always see "Reconnecting..." before a drop.
   */
  startSweeper(intervalMs = Math.min(5000, Math.max(500, config.graceSeconds * 250))) {
    this.sweeper = setInterval(() => void this.sweepStale().catch(console.error), intervalMs);
    this.sweeper.unref?.();
  }

  stop() {
    if (this.sweeper) clearInterval(this.sweeper);
    this.graceTimers.forEach(clearTimeout);
    this.graceTimers.clear();
  }

  /**
   * Returns the session plus its private key. The key is shown to the creator once and only its hash is stored;
   * every action on the session (media token, socket join, leave) must present it, because sessionIds are public.
   */
  async create(input: JoinInput, ipKey = "", roomId = config.roomId): Promise<{ session: Session; key: string }> {
    const active = await this.store.list(roomId);
    if (active.length >= config.roomCapacity) throw new RoomFullError("Library is full right now");
    if (ipKey && active.filter((s) => s.ipKey === ipKey).length >= config.maxSessionsPerIp) {
      throw new TooManySessionsError("Too many people are already studying from your network. Try again later.");
    }
    const t = this.now();
    const key = nanoid(32);
    const s: Session = {
      sessionId: nanoid(21), roomId, displayName: input.name, title: input.title,
      description: input.description, joinedAt: t, lastHeartbeat: t,
      connectionState: "connected", mediaState: "pending", keyHash: sha256(key), ipKey,
    };
    await this.store.put(s);
    // Not public until media is confirmed (see setMediaState). A session that never confirms is
    // removed by the sweeper after PENDING_TIMEOUT_MS.
    return { session: s, key };
  }

  get(id: string) { return this.store.get(id); }

  /** The session, only if `key` is its private key. */
  async verify(id: unknown, key: unknown): Promise<Session | null> {
    if (typeof id !== "string" || typeof key !== "string" || !key) return null;
    const s = await this.store.get(id);
    return s && s.keyHash && safeEqual(sha256(key), s.keyHash) ? s : null;
  }

  /** Public participants: only sessions whose media has been confirmed, oldest (longest studying) first. */
  async list(roomId = config.roomId) {
    return (await this.store.list(roomId))
      .filter((s) => s.mediaState !== "pending")
      .sort((a, b) => a.joinedAt - b.joinedAt);
  }

  async setMediaState(id: string, mediaState: Session["mediaState"]) {
    const prev = await this.store.get(id);
    if (!prev) return null;
    const s = await this.store.patch(id, { mediaState });
    if (s) this.emit(prev.mediaState === "pending" && mediaState !== "pending" ? "joined" : "updated", toPublic(s));
    return s;
  }

  async heartbeat(id: string) {
    this.clearGrace(id);
    const prev = await this.store.get(id);
    if (!prev) return null;
    const s = await this.store.patch(id, { lastHeartbeat: this.now(), connectionState: "connected" });
    if (s && prev.connectionState !== "connected" && s.mediaState !== "pending") this.emit("updated", toPublic(s));
    return s;
  }

  /** Socket attached/reattached to an existing session. */
  attach(id: string) { return this.heartbeat(id); }

  /** Socket dropped: mark reconnecting and start grace timer. */
  async detach(id: string) {
    const s = await this.store.patch(id, { connectionState: "reconnecting" });
    if (!s) return;
    if (s.mediaState !== "pending") this.emit("updated", toPublic(s));
    this.clearGrace(id);
    const t = setTimeout(() => void this.end(id, "grace-expired").catch(console.error), config.graceSeconds * 1000);
    t.unref?.();
    this.graceTimers.set(id, t);
  }

  async end(id: string, reason = "leave"): Promise<boolean> {
    this.clearGrace(id);
    const ok = await this.store.remove(id);
    if (ok) this.emit("left", id, reason);
    return ok;
  }

  async sweepStale(roomId = config.roomId) {
    const t = this.now();
    const cutoff = t - config.graceSeconds * 1000;
    // Silent network loss (no socket close): flag as reconnecting once heartbeats are overdue, remove after grace.
    const warnAfter = Math.min(15_000, (config.graceSeconds * 1000) / 2);
    for (const s of await this.store.list(roomId)) {
      if (s.lastHeartbeat < cutoff) await this.end(s.sessionId, "stale");
      else if (s.mediaState === "pending" && s.joinedAt < t - PENDING_TIMEOUT_MS) await this.end(s.sessionId, "never-published");
      else if (s.connectionState === "connected" && s.lastHeartbeat < t - warnAfter) {
        const u = await this.store.patch(s.sessionId, { connectionState: "reconnecting" });
        if (u && u.mediaState !== "pending") this.emit("updated", toPublic(u));
      }
    }
  }

  private clearGrace(id: string) {
    const t = this.graceTimers.get(id);
    if (t) { clearTimeout(t); this.graceTimers.delete(id); }
  }

  report(entry: Record<string, unknown>) { return this.store.addReport({ ...entry, at: this.now() }); }
}
