import { config } from "../config.js";

/** Best-effort moderator alert on a report. Works with Discord ("content") and Slack ("text") incoming webhooks. */
/** Slack turns <!channel>, <!here>, <@U123> into pings and Discord pings @everyone: drop the trigger characters. */
export const defang = (v: string) => v.replace(/[<>@]/g, "");

export async function notifyReport(r: { targetSessionId: string; targetName: string; reason: string }) {
  if (!config.reportWebhookUrl) return;
  const name = defang(r.targetName), reason = defang(r.reason);
  const text = `Report in Virtual Library: "${name}" (session ${r.targetSessionId})${reason ? ` - reason: ${reason}` : ""}. ` +
    `Remove with DELETE /api/admin/sessions/${r.targetSessionId}`;
  try {
    const res = await fetch(config.reportWebhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // allowed_mentions: a reported name like "@everyone" must not ping the whole Discord server.
      body: JSON.stringify({ content: text, text, allowed_mentions: { parse: [] } }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) console.error(`[alerts] report webhook returned ${res.status}`);
  } catch (e) {
    console.error("[alerts] report webhook failed:", (e as Error).message);
  }
}
