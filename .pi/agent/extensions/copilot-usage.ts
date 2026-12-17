/**
 * GitHub Copilot usage line for pi (sibling of claude-usage.ts).
 *
 * Shown below the prompt only while the active model uses the `github-copilot` provider.
 * Reuses the GitHub OAuth token from pi's own Copilot login (auth.json `refresh` field)
 * and queries the same endpoint VS Code uses. No model call is made. e.g.
 * `credits ██░░░░░░░░ 10% 6,061 / 60,000 · resets Jan 1`
 */

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const WIDGET_KEY = "copilot-usage";
const PROVIDER = "github-copilot";
const ENDPOINT = "https://api.github.com/copilot_internal/user";

const MIN_INTERVAL_MS = 60_000;
const DEFAULT_BACKOFF_MS = 5 * 60_000;

const BAR_WIDTH = 10;
const RESET = "\x1b[0m";
const DIM = "\x1b[2m";

interface Snapshot {
  percent_remaining?: number;
  entitlement?: number;
  remaining?: number;
  unlimited?: boolean;
  overage_count?: number;
  overage_permitted?: boolean;
  token_based_billing?: boolean;
}
interface UserInfo {
  copilot_plan?: string;
  quota_reset_date?: string;
  quota_snapshots?: Record<string, Snapshot | undefined>;
}

const colorFor = (p: number) => (p >= 90 ? "\x1b[31m" : p >= 70 ? "\x1b[33m" : "\x1b[32m");
const num = (n: number) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(n);

function segment(label: string, rawPercent: number, suffix = ""): string {
  const percent = Math.max(0, Math.min(100, Math.round(rawPercent)));
  const filled = Math.round((percent / 100) * BAR_WIDTH);
  const color = colorFor(percent);
  const bar = `${color}${"█".repeat(filled)}${DIM}${"░".repeat(BAR_WIDTH - filled)}${RESET}`;
  return `${DIM}${label}${RESET} ${bar} ${color}${percent}%${RESET}${suffix}`;
}

async function githubToken(): Promise<string> {
  const dir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
  const auth = JSON.parse(await readFile(join(dir, "auth.json"), "utf8"));
  const token = auth?.[PROVIDER]?.refresh;
  if (typeof token !== "string") throw new Error("no Copilot login in pi (run /login)");
  return token;
}

class RateLimited extends Error {
  constructor(readonly retryAfterMs: number) {
    super("rate limited");
  }
}

async function fetchLine(): Promise<string> {
  const response = await fetch(ENDPOINT, {
    headers: {
      Authorization: `token ${await githubToken()}`,
      "Editor-Version": "vscode/1.99.0",
      "User-Agent": "GitHubCopilotChat/0.26.7",
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 429) {
    const seconds = Number(response.headers.get("retry-after"));
    throw new RateLimited(Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : DEFAULT_BACKOFF_MS);
  }
  if (!response.ok) throw new Error(`usage API returned ${response.status}`);
  const data = (await response.json()) as UserInfo;

  const q = data.quota_snapshots?.premium_interactions;
  if (!q) throw new Error("usage API returned no quota");
  const unit = q.token_based_billing ? "credits" : "premium";

  let text: string;
  if (q.unlimited) {
    text = `${DIM}${unit} unlimited${RESET}`;
  } else {
    const entitlement = q.entitlement ?? 0;
    const used = Math.max(0, entitlement - (q.remaining ?? 0));
    const percent = typeof q.percent_remaining === "number" ? 100 - q.percent_remaining : entitlement ? (used / entitlement) * 100 : 0;
    text = segment(unit, percent, ` ${DIM}${num(used)} / ${num(entitlement)}${RESET}`);
    if (q.overage_count) text += ` ${DIM}(+${num(q.overage_count)} overage)${RESET}`;
  }
  if (data.quota_reset_date) {
    const d = new Date(`${data.quota_reset_date}T00:00:00`);
    if (!Number.isNaN(d.getTime())) {
      text += ` ${DIM}· resets ${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })}${RESET}`;
    }
  }
  return text;
}

export default function (pi: ExtensionAPI) {
  let refreshing = false;
  let last: { text: string; at: number } | undefined;
  let nextAllowedAt = 0;
  let notice: string | undefined;

  function show(ctx: ExtensionContext) {
    ctx.ui.setWidget(
      WIDGET_KEY,
      () => ({
        render: () => {
          if (!last) return [` ${DIM}Copilot usage unavailable: ${notice ?? "no data"}${RESET}`];
          const mins = Math.round((Date.now() - last.at) / 60_000);
          const stale = notice ? ` ${DIM}(stale ${mins < 1 ? "<1m" : mins < 60 ? `${mins}m` : `${Math.round(mins / 60)}h`}: ${notice})${RESET}` : "";
          return [` ${last.text}${stale}`];
        },
        invalidate() {},
      }),
      { placement: "belowEditor" },
    );
  }

  async function refresh(ctx: ExtensionContext, model = ctx.model) {
    if (!ctx.hasUI) return;
    if (model?.provider !== PROVIDER) {
      ctx.ui.setWidget(WIDGET_KEY, undefined);
      return;
    }
    if (refreshing) return;
    if (Date.now() < nextAllowedAt) {
      show(ctx);
      return;
    }
    refreshing = true;
    try {
      last = { text: await fetchLine(), at: Date.now() };
      notice = undefined;
      nextAllowedAt = Date.now() + MIN_INTERVAL_MS;
    } catch (error) {
      notice = (error instanceof Error ? error.message : String(error)).slice(0, 80);
      nextAllowedAt = Date.now() + (error instanceof RateLimited ? error.retryAfterMs : MIN_INTERVAL_MS);
    } finally {
      refreshing = false;
    }
    show(ctx);
  }

  pi.on("session_start", (_e, ctx) => refresh(ctx));
  pi.on("agent_settled", (_e, ctx) => refresh(ctx));
  pi.on("model_select", (e, ctx) => refresh(ctx, e.model));
}
