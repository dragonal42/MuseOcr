import webpush from "web-push";
import { ApiError, type PushSubscription } from "./jobs";

const publicKey = process.env.MUSEOCR_VAPID_PUBLIC_KEY?.trim();
const privateKey = process.env.MUSEOCR_VAPID_PRIVATE_KEY?.trim();
const subject = process.env.MUSEOCR_VAPID_SUBJECT || "https://billiar.info";
export const pushPublicKey = publicKey && privateKey ? publicKey : null;
if (publicKey && privateKey) webpush.setVapidDetails(subject, publicKey, privateKey);

export function readSubscription(value: FormDataEntryValue | null): PushSubscription | undefined {
  if (value === null || !pushPublicKey) return;
  try {
    if (typeof value !== "string" || value.length > 4096) throw new Error();
    const { endpoint, keys } = JSON.parse(value);
    const url = new URL(endpoint);
    const hostname = url.hostname;
    const allowed = hostname === "web.push.apple.com" || hostname.endsWith(".push.apple.com") ||
      (hostname === "fcm.googleapis.com" && url.pathname.startsWith("/fcm/send/")) ||
      (hostname === "updates.push.services.mozilla.com" && url.pathname.startsWith("/wpush/"));
    if (!allowed || url.protocol !== "https:" || url.port || url.username || url.password ||
        url.hash || url.pathname === "/" || typeof keys?.p256dh !== "string" ||
        typeof keys?.auth !== "string" || !/^B[A-Za-z0-9_-]{86}$/.test(keys.p256dh) ||
        !/^[A-Za-z0-9_-]{22}$/.test(keys.auth)) throw new Error();
    return { endpoint: url.href, keys: { p256dh: keys.p256dh, auth: keys.auth } };
  } catch {
    throw new ApiError(400, "invalid_subscription", "L’abonnement aux notifications est invalide.");
  }
}

export async function notify(subscription: PushSubscription, job: { id: string; status: "completed" | "failed" }) {
  if (!pushPublicKey) return false;
  try {
    const ready = job.status === "completed";
    const url = new URL(process.env.BIBI_APP_URL || "https://billiar.info/jeux/bibitrumpet/");
    url.searchParams.set("museocrJob", job.id);
    const payload = JSON.stringify({
      ...job, tag: `museocr-${job.id}`, url: url.href,
      title: ready ? "Partition prête" : "Conversion impossible",
      body: ready ? "Ouvrez Bibi Trumpet pour récupérer la partition." : "Ouvrez Bibi Trumpet pour consulter le détail.",
    });
    const request = webpush.generateRequestDetails(subscription, payload, { TTL: 3600, urgency: "normal" });
    const result = await fetch(request.endpoint, {
      method: request.method, headers: request.headers, body: request.body,
      redirect: "error", signal: AbortSignal.timeout(8000),
    });
    await result.body?.cancel();
    return result.ok || (result.status >= 400 && result.status < 500 && result.status !== 429);
  } catch {
    return false;
  }
}
