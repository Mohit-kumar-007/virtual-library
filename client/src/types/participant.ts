export type ConnectionState = "connected" | "reconnecting" | "disconnected";
export interface Participant {
  sessionId: string;
  displayName: string;
  title: string;
  description: string;
  joinedAt: number; // server epoch ms
  connectionState: ConnectionState;
  mediaState: "pending" | "publishing" | "error";
}
/** `key` is this browser's private proof of ownership; never shown or sent to other users. */
export interface MySession { sessionId: string; key: string; roomId: string; joinedAt: number; }
