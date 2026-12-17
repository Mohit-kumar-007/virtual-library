export type ConnectionState = "connected" | "reconnecting" | "disconnected";

export interface Session {
  sessionId: string;
  roomId: string;
  displayName: string;
  title: string;
  description: string;
  joinedAt: number; // epoch ms, server clock
  lastHeartbeat: number;
  connectionState: ConnectionState;
  mediaState: "pending" | "publishing" | "error";
  /** sha256 of the private session key; only the owner's browser holds the key itself. */
  keyHash: string;
  /** Salted hash of the visitor's IP, used only to cap sessions per visitor. Never exposed. */
  ipKey: string;
}

/** Public view of a session (no secrets, no heartbeat internals). */
export interface PublicParticipant {
  sessionId: string;
  displayName: string;
  title: string;
  description: string;
  joinedAt: number;
  connectionState: ConnectionState;
  mediaState: Session["mediaState"];
}
