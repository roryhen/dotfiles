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

// The OAuth token is only read, never refreshed: refreshing rotates the refresh token and
// would invalidate the copy Claude Code holds.
async function fetchLine(pi: ExtensionAPI): Promise<string> {
  const keychain = await pi.exec("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"], {
    timeout: 10_000,
  });
  if (keychain.code !== 0) throw new Error("Claude Code login not found in keychain");
  const oauth = JSON.parse(keychain.stdout)?.claudeAiOauth;
  if (typeof oauth?.accessToken !== "string") throw new Error("no Claude Code access token");

  const response = await fetch(ENDPOINT, {
    headers: { Authorization: `Bearer ${oauth.accessToken}`, "anthropic-beta": "oauth-2025-04-20" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`usage API returned ${response.status}`);
  const data = (await response.json()) as Record<string, { utilization?: unknown } | null | undefined>;

  const parts: string[] = [];
  for (const [label, key] of WINDOWS) {
    const used = data[key]?.utilization;
    if (typeof used === "number") parts.push(segment(label, used));
  }
  if (parts.length === 0) {
    const spend = spendSegment(data.spend as Spend | null | undefined);
    if (spend) parts.push(spend);
  }
  if (parts.length === 0) throw new Error("usage API returned no limits");
  return parts.join(` ${DIM}·${RESET} `);
}

export default function (pi: ExtensionAPI) {
  let refreshing = false;
  let lastGood: string | undefined;

  function show(ctx: ExtensionContext, text: string) {
    ctx.ui.setWidget(
      WIDGET_KEY,
      () => ({ render: () => [` ${text}`], invalidate() {} }),
      { placement: "belowEditor" },
    );
  }

  async function refresh(ctx: ExtensionContext) {
    if (!ctx.hasUI || refreshing) return;
    refreshing = true;
    try {
      lastGood = await fetchLine(pi);
      show(ctx, lastGood);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      show(ctx, lastGood ? `${lastGood} ${DIM}(stale)${RESET}` : `${DIM}Claude usage unavailable: ${message.slice(0, 80)}${RESET}`);
    } finally {
      refreshing = false;
    }
  }

  pi.on("session_start", (_event, ctx) => refresh(ctx));
  pi.on("agent_settled", (_event, ctx) => refresh(ctx));
}
