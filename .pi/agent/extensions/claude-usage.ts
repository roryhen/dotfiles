/**
 * Claude plan usage line for pi.
 *
 * After each settled task, reads the session (5h) and weekly usage from the same
 * endpoint Claude Code's /usage uses and shows one line below the prompt, e.g.
 * `5h ███░░░░░░░ 23% · week ████░░░░░░ 41%`. Plans without those windows (Enterprise)
 * report spend against a credit limit instead, shown as
 * `spend ░░░░░░░░░░ 0% $0.75 / $3,000.00`. This makes no model call.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const WIDGET_KEY = "claude-usage";
const PROVIDERS = new Set(["anthropic", "claude-bridge"]);
const ENDPOINT = "https://api.anthropic.com/api/oauth/usage";
const KEYCHAIN_SERVICE = "Claude Code-credentials";

const BAR_WIDTH = 10;
const RESET = "\x1b[0m";
const DIM = "\x1b[2m";

const WINDOWS = [
  ["5h", "five_hour"],
  ["week", "seven_day"],
] as const;

function colorFor(percent: number): string {
  if (percent >= 90) return "\x1b[31m";
  if (percent >= 70) return "\x1b[33m";
  return "\x1b[32m";
}

// "2h14m" / "3d4h" / "<1m" until a reset time (ISO string or epoch seconds/ms); undefined if unparseable.
function untilReset(value: unknown, now = Date.now()): string | undefined {
  const t = typeof value === "number" ? (value < 1e12 ? value * 1000 : value) : typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(t)) return undefined;
  const mins = Math.max(0, Math.round((t - now) / 60_000));
  if (mins < 1) return "<1m";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h${String(mins % 60).padStart(2, "0")}m`;
  return `${Math.floor(hours / 24)}d${hours % 24}h`;
}

function age(ms: number): string {
  const mins = Math.round(ms / 60_000);
  return mins < 1 ? "<1m" : mins < 60 ? `${mins}m` : `${Math.round(mins / 60)}h`;
}

function segment(label: string, rawPercent: number, suffix = ""): string {
  const percent = Math.max(0, Math.min(100, Math.round(rawPercent)));
  const filled = Math.round((percent / 100) * BAR_WIDTH);
  const color = colorFor(percent);
  const bar = `${color}${"█".repeat(filled)}${DIM}${"░".repeat(BAR_WIDTH - filled)}${RESET}`;
  return `${DIM}${label}${RESET} ${bar} ${color}${percent}%${RESET}${suffix}`;
}

interface Amount {
  amount_minor?: unknown;
  currency?: unknown;
  exponent?: unknown;
}

interface Spend {
  enabled?: unknown;
  used?: Amount | null;
  limit?: Amount | null;
  percent?: unknown;
}

function major(amount: Amount | null | undefined): number | undefined {
  if (typeof amount?.amount_minor !== "number") return undefined;
  const exponent = typeof amount.exponent === "number" ? amount.exponent : 2;
  return amount.amount_minor / 10 ** exponent;
}

function money(value: number, amount: Amount | null | undefined): string {
  const digits = typeof amount?.exponent === "number" ? amount.exponent : 2;
  const options: Intl.NumberFormatOptions = { minimumFractionDigits: digits, maximumFractionDigits: digits };
  if (typeof amount?.currency === "string") {
    try {
      return new Intl.NumberFormat("en-US", { ...options, style: "currency", currency: amount.currency }).format(value);
    } catch {
      // Unknown currency code: fall through to a plain number.
    }
  }
  return new Intl.NumberFormat("en-US", options).format(value);
}

// Spend-based plans (Enterprise) have no 5h/week windows, only usage against a credit limit.
function spendSegment(spend: Spend | null | undefined): string | undefined {
  if (!spend || spend.enabled === false) return undefined;
  const used = major(spend.used);
  const limit = major(spend.limit);
  if (used === undefined) return undefined;
  if (limit === undefined || limit <= 0) {
    if (typeof spend.percent !== "number") return `${DIM}spend ${money(used, spend.used)}${RESET}`;
    return segment("spend", spend.percent, ` ${DIM}${money(used, spend.used)}${RESET}`);
  }
  return segment("spend", (used / limit) * 100, ` ${DIM}${money(used, spend.used)} / ${money(limit, spend.limit)}${RESET}`);
}

const MIN_INTERVAL_MS = 60_000;
const DEFAULT_BACKOFF_MS = 5 * 60_000;
const EXPIRED_MESSAGE = "token expired, run `claude` to re-auth";

class UsageError extends Error {
  constructor(message: string, readonly retryAfterMs?: number) {
    super(message);
  }
}

// Renders lazily so reset countdowns stay current on every redraw.
type Renderer = (now: number) => string;

let cachedToken: { token: string; expiresAt?: number } | undefined;

// The OAuth token is only read, never refreshed: refreshing rotates the refresh token and
// would invalidate the copy Claude Code holds. It is cached in memory until it expires or
// the API rejects it, then re-read from the keychain (Claude Code may have refreshed it).
async function getToken(pi: ExtensionAPI): Promise<string> {
  if (cachedToken && (cachedToken.expiresAt === undefined || cachedToken.expiresAt > Date.now() + 30_000)) {
    return cachedToken.token;
  }
  const keychain = await pi.exec("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"], {
    timeout: 10_000,
  });
  if (keychain.code !== 0) throw new UsageError("Claude Code login not found in keychain");
  const oauth = JSON.parse(keychain.stdout)?.claudeAiOauth;
  if (typeof oauth?.accessToken !== "string") throw new UsageError("no Claude Code access token");
  const expiresAt = typeof oauth.expiresAt === "number" ? oauth.expiresAt : undefined;
  if (expiresAt !== undefined && expiresAt <= Date.now()) {
    cachedToken = undefined;
    throw new UsageError(EXPIRED_MESSAGE);
  }
  cachedToken = { token: oauth.accessToken, expiresAt };
  return oauth.accessToken;
}

async function fetchRenderer(pi: ExtensionAPI): Promise<Renderer> {
  const token = await getToken(pi);
  const response = await fetch(ENDPOINT, {
    headers: { Authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20" },
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 401) {
    cachedToken = undefined;
    throw new UsageError(EXPIRED_MESSAGE);
  }
  if (response.status === 429) {
    const seconds = Number(response.headers.get("retry-after"));
    throw new UsageError("rate limited", Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : DEFAULT_BACKOFF_MS);
  }
  if (!response.ok) throw new UsageError(`usage API returned ${response.status}`);
  const data = (await response.json()) as Record<string, { utilization?: unknown; resets_at?: unknown } | null | undefined>;

  const windows: Array<{ label: string; used: number; resetsAt: unknown }> = [];
  for (const [label, key] of WINDOWS) {
    const used = data[key]?.utilization;
    if (typeof used === "number") windows.push({ label, used, resetsAt: data[key]?.resets_at });
  }
  if (windows.length > 0) {
    return (now) =>
      windows
        .map((w) => {
          const reset = untilReset(w.resetsAt, now);
          return segment(w.label, w.used, reset ? ` ${DIM}↻${reset}${RESET}` : "");
        })
        .join(` ${DIM}·${RESET} `);
  }
  const spend = spendSegment(data.spend as Spend | null | undefined);
  if (!spend) throw new UsageError("usage API returned no limits");
  return () => spend;
}

export default function (pi: ExtensionAPI) {
  let refreshing = false;
  let last: { render: Renderer; at: number } | undefined;
  let nextAllowedAt = 0;
  let notice: string | undefined; // why the shown data may be stale

  function show(ctx: ExtensionContext) {
    ctx.ui.setWidget(
      WIDGET_KEY,
      () => ({
        render: () => {
          const now = Date.now();
          if (!last) return [` ${DIM}Claude usage unavailable: ${notice ?? "no data"}${RESET}`];
          const stale = notice ? ` ${DIM}(stale ${age(now - last.at)}: ${notice})${RESET}` : "";
          return [` ${last.render(now)}${stale}`];
        },
        invalidate() {},
      }),
      { placement: "belowEditor" },
    );
  }

  async function refresh(ctx: ExtensionContext, model = ctx.model) {
    if (!ctx.hasUI) return;
    if (!model || !PROVIDERS.has(model.provider)) {
      ctx.ui.setWidget(WIDGET_KEY, undefined);
      return;
    }
    if (refreshing) return;
    if (Date.now() < nextAllowedAt) {
      show(ctx); // throttled: re-show cached data (e.g. after switching back from another provider)
      return;
    }
    refreshing = true;
    try {
      last = { render: await fetchRenderer(pi), at: Date.now() };
      notice = undefined;
      nextAllowedAt = Date.now() + MIN_INTERVAL_MS;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      notice = message.slice(0, 80);
      const wait = error instanceof UsageError && error.retryAfterMs ? error.retryAfterMs : MIN_INTERVAL_MS;
      nextAllowedAt = Date.now() + wait;
      if (error instanceof UsageError && error.retryAfterMs) notice += ` ${age(wait)}`;
    } finally {
      refreshing = false;
    }
    show(ctx);
  }

  pi.on("session_start", (_event, ctx) => refresh(ctx));
  pi.on("agent_settled", (_event, ctx) => refresh(ctx));
  pi.on("model_select", (event, ctx) => refresh(ctx, event.model));
}
