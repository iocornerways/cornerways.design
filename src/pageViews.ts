/**
 * Reports which screen is open to the app's own server, so Mission Control
 * can say which pages get used. The path only: no search, no title, and the
 * server turns ids into ":id" before keeping it (normalisePath in
 * ./telemetry.ts). No cookie is set and nothing leaves the site.
 *
 * Call once, from the app's entry file. Moving between screens doesn't
 * reload the page, so history changes are watched as well as the first load.
 */

/** Kept in step with VIEW_PATH in ./telemetry.ts, which can't be imported here: it pulls in Hono. */
const VIEW_PATH = "/api/telemetry/view";

let installed = false;

export function installPageViews(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  let last: string | null = null;

  const report = () => {
    const path = window.location.pathname;
    if (path === last) return;
    // Only the first view can have come from somewhere else.
    const body = JSON.stringify(last === null ? { p: path, r: document.referrer } : { p: path });
    last = path;
    try {
      if (!navigator.sendBeacon?.(VIEW_PATH, body)) {
        void fetch(VIEW_PATH, { method: "POST", body, keepalive: true, credentials: "same-origin" }).catch(() => {});
      }
    } catch {
      // Counting a view must never break the page.
    }
  };

  const pushState = window.history.pushState.bind(window.history);
  window.history.pushState = (...args: Parameters<History["pushState"]>) => {
    pushState(...args);
    report();
  };
  window.addEventListener("popstate", report);
  report();
}
