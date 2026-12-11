/** Browser notifications: optional, and only after a click on "Allow notifications". Never asked on load. */

export type NotifyPermission = "unsupported" | "default" | "granted" | "denied";

export function notifyPermission(): NotifyPermission {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  return Notification.permission;
}

/** Call only from a click handler. */
export async function requestNotifyPermission(): Promise<NotifyPermission> {
  if (notifyPermission() === "unsupported") return "unsupported";
  try {
    return await Notification.requestPermission();
  } catch {
    return notifyPermission();
  }
}

/** Show one notification when the tab is in the background; clicking it brings the tab back. Failures are silent. */
export function showNotification(title: string, body: string, onClick: () => void): void {
  if (notifyPermission() !== "granted" || !document.hidden) return;
  try {
    const n = new Notification(title, { body, tag: "wtr-forecast" });
    n.onclick = () => {
      window.focus();
      onClick();
      n.close();
    };
  } catch {
    /* some browsers only allow notifications from a service worker: the in-app alert still shows */
  }
}
