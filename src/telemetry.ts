/**
 * Usage telemetry for every Cornerways Worker, written to one Workers
 * Analytics Engine dataset (`cornerways_events`) that Mission Control
 * (admin.cornerways.io) reads through the WAE SQL API.
 *
 * Server-only: import from "@cornerways/design/telemetry", never from the
 * package root, so client bundles don't pull in Hono.
 *
 * Counts only, never content: a data point records which app, feature and
 * household did something, never what the list, recipe or trip said.
 *
 * WAE columns are positional, so the order below IS the schema. Append new
 * fields at the end; never reorder or reuse a slot, because queries over old
 * rows would read the wrong column.
 *
 *   blob1  app          "todo", "hub", ...
 *   blob2  env          "production" | "test" | "development"
 *   blob3  kind         "request" | "page" | "view" | "event" | "cron"
 *   blob4  feature      "items", "lists", "auth", ... (first path segment after /api/), or the event's prefix
 *   blob5  name         "PATCH /api/items/:id" for requests, "item.created" for events,
 *                       "/recipes/:id" for views
 *   blob6  householdId  "" when signed out
 *   blob7  actorId      mem_… or dev_…, "" when signed out
 *   blob8  actorKind    "member" | "device" | "anon"
 *   blob9  statusClass  "2xx" | "3xx" | "4xx" | "5xx" ("" for events)
 *   blob10 referrer     the site that linked here, host only ("" unless a signed-out view)
 *   blob11 country      two letters ("" unless a signed-out view)
 *   double1 latencyMs
 *   double2 status      HTTP status (0 for events)
 *   index1 householdId, or "anon" (the sampling key)
 */
import type { Context, MiddlewareHandler } from "hono";
import { routePath } from "hono/route";

/** The slice of AnalyticsEngineDataset we use, so this file needs no workers-types. */
export interface EventsDataset {
  writeDataPoint(point: { blobs?: string[]; doubles?: number[]; indexes?: string[] }): void;
}

export type Actor = { householdId: string; memberId: string };

export type TrackPoint = {
  kind: "request" | "page" | "view" | "event" | "cron";
  feature: string;
  name: string;
  actor?: Actor | null;
  status?: number;
  latencyMs?: number;
  referrer?: string;
  country?: string;
};

/**
 * One line of the activity log: a member changing something, or an agent
 * calling a tool. The action and the ids it touched, never what was written.
 */
export type ActivityEntry = {
  app: string;
  householdId: string;
  actorId: string;
  via: "web" | "agent";
  /** "PATCH /api/items/:id" for a member's change, "tool.todo_add_items" for an agent's call. */
  action: string;
  /** The ids in the address or the call, as "name=value" pairs; "" when there are none. */
  targetIds: string;
  status: number;
  durationMs: number;
  /** The agent's client name, for agent calls. */
  client?: string;
};

/** The hub's HouseholdService, or anything else that keeps the activity log. */
export interface ActivitySink {
  recordActivity(entry: ActivityEntry): Promise<unknown>;
}

export type TelemetryOptions = {
  /** Short app key, matching APPS in apps.ts where there is one ("hub" for cornerways.io). */
  app: string;
  /** Reads the dataset from env; undefined (local dev without the binding, or an old config) disables tracking. */
  dataset: (c: Context<any>) => EventsDataset | undefined;
  /** Who made the request, read after the handler runs. */
  actor: (c: Context<any>) => Actor | null | undefined | Promise<Actor | null | undefined>;
  environment: (c: Context<any>) => string | undefined;
  /**
   * Requests not to record at all, checked before the handler runs. For
   * background polls that would swamp the free plan's 100,000 points a day
   * and say nothing about usage (a kiosk asking for commands every 10s, a
   * dashboard refreshing every few seconds).
   */
  skip?: (c: Context<any>) => boolean;
  /**
   * Which signed-out requests to record. "useful" (the default) keeps only
   * what tells us something: a signed-out request that reached a real route
   * or page and succeeded (the weather board, the hub's sign-in steps), or
   * one that failed with a 5xx. Bot probes of unknown paths, the sign-in
   * wall's 401s and redirects, and anything announcing itself as a crawler
   * or script are dropped. "all" records every signed-out request.
   */
  anonymous?: "useful" | "all";
  /**
   * Where a member's changes are logged: every signed-in request that isn't
   * a read (POST, PUT, PATCH, DELETE) that reached a real route, with its
   * outcome. Apps pass their HOUSEHOLD binding. Left out, nothing is logged.
   */
  activity?: (c: Context<any>) => ActivitySink | undefined;
  /**
   * Names for the requests worth counting as a feature being used, by method
   * and route pattern: { "POST /api/recipes": "recipe.created" }. A request
   * to one of these that succeeds also writes that event, so Mission Control
   * can show "recipes created" without each handler saying so. Dotted, past
   * tense, as trackEvent takes.
   */
  events?: Record<string, string>;
  /**
   * Whether signed-out page views are counted (see VIEW_PATH). Only the hub
   * sets this, for its public pages; in the apps a view needs a session.
   */
  publicViews?: boolean;
};

function actorKind(actor: Actor | null | undefined): "member" | "device" | "anon" {
  if (!actor) return "anon";
  return actor.memberId.startsWith("dev_") ? "device" : "member";
}

function statusClass(status: number | undefined): string {
  return status ? `${Math.floor(status / 100)}xx` : "";
}

/** Writes one data point. Never throws: telemetry must not break a request. */
export function track(dataset: EventsDataset | undefined, app: string, env: string | undefined, point: TrackPoint): void {
  if (!dataset) return;
  try {
    const actor = point.actor ?? null;
    dataset.writeDataPoint({
      blobs: [
        app,
        env ?? "development",
        point.kind,
        point.feature,
        point.name,
        actor?.householdId ?? "",
        actor?.memberId ?? "",
        actorKind(actor),
        statusClass(point.status),
        point.referrer ?? "",
        point.country ?? "",
      ],
      doubles: [point.latencyMs ?? 0, point.status ?? 0],
      indexes: [actor?.householdId || "anon"],
    });
  } catch (err) {
    console.warn("telemetry: writeDataPoint failed", err);
  }
}

/** "item.created" → feature "item". */
export function trackEvent(
  dataset: EventsDataset | undefined,
  app: string,
  env: string | undefined,
  name: string,
  actor?: Actor | null,
): void {
  track(dataset, app, env, { kind: "event", feature: name.split(".")[0] ?? name, name, actor });
}

/**
 * Runs a scheduled job and records one "cron" point for it: status 200 if
 * it finished, 500 if it threw (then rethrows), plus how long it took. This
 * is the heartbeat Mission Control's Health page checks.
 */
export async function trackCron<T>(
  dataset: EventsDataset | undefined,
  app: string,
  env: string | undefined,
  name: string,
  job: () => Promise<T>,
): Promise<T> {
  const started = Date.now();
  let status = 500;
  try {
    const result = await job();
    status = 200;
    return result;
  } finally {
    track(dataset, app, env, { kind: "cron", feature: "cron", name, status, latencyMs: Date.now() - started });
  }
}

/**
 * User agents that say they're a crawler, a scanner or a script. Cloudflare's
 * own bot scoring needs a paid plan; this catches the ones honest enough to
 * say so (and an empty user agent, which no browser sends).
 */
const SELF_DECLARED_BOT =
  /bot|crawl|spider|slurp|scan|curl|wget|python|httpx|aiohttp|go-http-client|okhttp|java\/|libwww|perl|ruby|php|headless|phantom|scrapy|axios|node-fetch|undici|postman|insomnia|zgrab|masscan|nmap|nuclei|nikto|sqlmap|feed|monitor|uptime|preview/i;

export function isSelfDeclaredBot(userAgent: string | undefined): boolean {
  return !userAgent || SELF_DECLARED_BOT.test(userAgent);
}

/** Whether a signed-out request is worth a data point; see TelemetryOptions.anonymous. */
function keepAnonymous(options: { userAgent: string | undefined; status: number; matched: boolean; isPage: boolean }): boolean {
  if (isSelfDeclaredBot(options.userAgent)) return false;
  if (options.status >= 500) return true;
  if (options.status < 200 || options.status >= 300) return false;
  return options.matched || options.isPage;
}

function featureFor(pathname: string): string {
  const parts = pathname.split("/").filter(Boolean);
  return parts[0] === "api" ? (parts[1] ?? "api") : "page";
}

/**
 * Where the browser reports a page view (installPageViews in the package
 * root). No app registers this route: the telemetry middleware answers it
 * itself, after the app's own sign-in and origin checks have run.
 */
export const VIEW_PATH = "/api/telemetry/view";

const DATE_SEGMENT = /^\d{4}-\d{2}(-\d{2})?$/;
const WORD_SEGMENT = /^[a-z][a-z-]{0,23}$/;

/**
 * "/recipes/8417f848/cook" → "/recipes/:id/cook". Only short lowercase
 * words survive; anything else in an address (an id, a share token, a
 * search) becomes ":id", and a date ":date", so a view says which screen
 * was opened and never which recipe, note or trip.
 */
export function normalisePath(pathname: string): string {
  const parts = pathname.split("?")[0]!.split("#")[0]!.split("/").filter(Boolean).slice(0, 6);
  const out = parts.map((part) => (DATE_SEGMENT.test(part) ? ":date" : WORD_SEGMENT.test(part) ? part : ":id"));
  return `/${out.join("/")}`;
}

/** "https://news.example.com/item?id=1" → "news.example.com"; "" for our own sites or anything unreadable. */
export function referrerHost(referrer: unknown, ownHost: string): string {
  if (typeof referrer !== "string" || !referrer) return "";
  try {
    const host = new URL(referrer).hostname.toLowerCase().replace(/^www\./, "");
    const own = ownHost.toLowerCase().split(":")[0]!;
    const family = own.split(".").slice(-2).join(".");
    if (!host || host === own || host === family || host.endsWith(`.${family}`)) return "";
    return /^[a-z0-9.-]{1,80}$/.test(host) ? host : "";
  } catch {
    return "";
  }
}

async function readActor(c: Context<any>, options: TelemetryOptions): Promise<Actor | null> {
  try {
    return (await options.actor(c)) ?? null;
  } catch {
    return null;
  }
}

/**
 * Answers a page-view report. Nothing else handles VIEW_PATH, so by now the
 * app has either refused the request (signed out, or sent from another
 * site: left as it is, and not counted) or found no route for it.
 */
async function recordView(c: Context<any>, options: TelemetryOptions, body: string): Promise<void> {
  const status = c.res?.status ?? 0;
  if (status === 401 || status === 403) return;
  const actor = await readActor(c, options);
  const userAgent = c.req.header("user-agent");
  if (actor || (options.publicViews && !isSelfDeclaredBot(userAgent))) {
    let report: { p?: unknown; r?: unknown } = {};
    try {
      report = JSON.parse(body.slice(0, 1024)) as { p?: unknown; r?: unknown };
    } catch {
      report = {};
    }
    if (typeof report.p === "string" && report.p.startsWith("/")) {
      const host = c.req.header("host") ?? new URL(c.req.url).host;
      const cf = (c.req.raw as Request & { cf?: { country?: unknown } }).cf;
      track(options.dataset(c), options.app, options.environment(c), {
        kind: "view",
        feature: "view",
        name: normalisePath(report.p),
        actor,
        status: 200,
        // Where a visitor came from is only kept for signed-out views of
        // public pages; a member's views say which screen and nothing else.
        referrer: actor ? "" : referrerHost(report.r, host),
        country: !actor && typeof cf?.country === "string" && /^[A-Z]{2}$/.test(cf.country) ? cf.country : "",
      });
    }
  }
  c.res = undefined;
  c.res = new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const ID_VALUE = /^[A-Za-z0-9_.:-]{1,80}$/;

/** { id: "abc", listId: "l1" } → "id=abc listId=l1"; values that aren't plain ids are left out. */
export function targetIds(params: Record<string, unknown>): string {
  return Object.entries(params)
    .filter(([key, value]) => typeof value === "string" && ID_VALUE.test(value) && /^[A-Za-z]{1,24}$/.test(key))
    .slice(0, 6)
    .map(([key, value]) => `${key}=${value as string}`)
    .join(" ");
}

function logActivity(c: Context<any>, options: TelemetryOptions, actor: Actor, pattern: string, status: number, started: number): void {
  const sink = options.activity?.(c);
  if (!sink) return;
  let params: Record<string, unknown> = {};
  try {
    params = c.req.param() as Record<string, unknown>;
  } catch {
    params = {};
  }
  const write = Promise.resolve()
    .then(() =>
      sink.recordActivity({
        app: options.app,
        householdId: actor.householdId,
        actorId: actor.memberId,
        via: "web",
        action: `${c.req.method} ${pattern}`,
        targetIds: targetIds(params),
        status,
        durationMs: Date.now() - started,
      }),
    )
    .catch((err) => console.warn("telemetry: activity not recorded", err));
  try {
    c.executionCtx.waitUntil(write);
  } catch {
    // No execution context (a test): the write is already on its way.
  }
}

async function recordRequest(c: Context<any>, options: TelemetryOptions, started: number, viewReport: string | null): Promise<void> {
  const pathname = new URL(c.req.url).pathname;
  if (pathname === VIEW_PATH) {
    if (viewReport !== null) await recordView(c, options, viewReport);
    return;
  }
  const isApi = pathname.startsWith("/api/");
  const isPage = !isApi && c.req.method === "GET" && (c.req.header("accept") ?? "").includes("text/html");
  if (isApi || isPage) {
    const actor = await readActor(c, options);
    // The pattern the responding route was registered under, so
    // /api/items/abc and /api/items/xyz count as one route. A request
    // only the catch-all answered (a bot probing /api/.env, a typo) is
    // "(unmatched)" rather than its raw path, so probes can't mint an
    // endless list of route names.
    let pattern = "(unmatched)";
    try {
      const registered = routePath(c);
      if (registered && registered !== "*" && registered !== "/*") pattern = registered;
    } catch {
      // leave it unmatched
    }
    const status = c.res?.status ?? 0;
    if (
      !actor &&
      (options.anonymous ?? "useful") === "useful" &&
      !keepAnonymous({ userAgent: c.req.header("user-agent"), status, matched: pattern !== "(unmatched)", isPage })
    ) {
      return;
    }
    track(options.dataset(c), options.app, options.environment(c), {
      kind: isApi ? "request" : "page",
      feature: featureFor(pathname),
      name: isApi ? `${c.req.method} ${pattern}` : "page",
      actor,
      status,
      latencyMs: Date.now() - started,
    });
    const event = isApi ? options.events?.[`${c.req.method} ${pattern}`] : undefined;
    if (event && status >= 200 && status < 300) trackEvent(options.dataset(c), options.app, options.environment(c), event, actor);
    // A member's change that reached a real route goes in the activity log
    // too, whatever its outcome. Devices (a kitchen tablet) are left out.
    if (isApi && actor && actorKind(actor) === "member" && !READ_METHODS.has(c.req.method) && pattern !== "(unmatched)") {
      logActivity(c, options, actor, pattern, status, started);
    }
  }
}

/**
 * Hono middleware: one data point per API request (kind "request") and per
 * HTML page load (kind "page"). Static assets, icons and manifests are
 * skipped. It also answers the browser's page-view reports (kind "view",
 * see VIEW_PATH) and, given `activity`, logs members' changes. Mount it
 * first so latency covers auth too.
 */
export function telemetry(options: TelemetryOptions): MiddlewareHandler<any> {
  return async (c, next) => {
    if (options.skip?.(c)) return next();
    const started = Date.now();
    // A page-view report is read from a copy before the app sees the request:
    // with no route for it, an app's catch-all hands the request, body and
    // all, to its static assets, and there'd be nothing left to read after.
    const isView = c.req.method === "POST" && c.req.path === VIEW_PATH;
    const viewReport = isView
      ? await c.req.raw
          .clone()
          .text()
          .catch(() => "")
      : null;
    try {
      await next();
    } finally {
      await recordRequest(c, options, started, viewReport).catch((err) => console.warn("telemetry: recording failed", err));
    }
  };
}
