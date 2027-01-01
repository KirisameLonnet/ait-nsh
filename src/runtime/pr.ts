// `PullRequestPort` over `checkout.pr.*`, `checkout.forge.get_check_details`,
// and `checkout.forge|github.set_auto_merge`. Writes are sent once and never auto-retried.

import type { HostView } from "ait-client-core";
import { signal } from "nsh";

import type {
  PrCheck,
  PrCheckDetails,
  PrStatus,
  PrTimelineItem,
  PullRequestPort,
} from "../panels/diff/pr-port";
import { type CorePort, failure } from "./host";
import { list, num, obj, str } from "./wire";

function prErrorMessage(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string") return raw || null;
  const o = obj(raw);
  const message = str(o.message);
  const details = str(o.details);
  const parts = [message, details].filter((p): p is string => Boolean(p && p.trim()));
  if (parts.length > 0) return parts.join("\n");
  return str(o.code) ?? null;
}

function parsePrNumber(url: string): number | null {
  const match = url.match(/(\d+)\/?$/);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isFinite(n) ? n : null;
}

function parsePrStatus(raw: unknown): PrStatus | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const s = obj(raw);
  const url = str(s.url);
  if (!url) return null;
  const checks: PrCheck[] = list(s.checks).map((cRaw) => {
    const c = obj(cRaw);
    return {
      name: str(c.name) ?? "",
      status: str(c.status) ?? "pending",
      url: str(c.url) ?? null,
      workflow: str(c.workflow),
      duration: str(c.duration),
      checkRunId: num(c.checkRunId),
      workflowRunId: num(c.workflowRunId),
    };
  });
  const mergeableRaw = str(s.mergeable);
  const mergeable =
    mergeableRaw === "MERGEABLE" || mergeableRaw === "CONFLICTING" ? mergeableRaw : "UNKNOWN";
  const github = obj(s.github);
  const autoMergeEnabled = Boolean(github.autoMergeRequest) || github.autoMergeEnabled === true;

  return {
    forge: str(s.forge) ?? "github",
    number: num(s.number) ?? parsePrNumber(url),
    url,
    title: str(s.title) ?? "",
    state: str(s.state) ?? "open",
    baseRefName: str(s.baseRefName) ?? "",
    headRefName: str(s.headRefName) ?? "",
    isMerged: s.isMerged === true,
    isDraft: s.isDraft === true,
    mergeable,
    checksStatus: str(s.checksStatus),
    reviewDecision: str(s.reviewDecision) ?? null,
    repoOwner: str(s.repoOwner),
    repoName: str(s.repoName),
    checks,
    autoMergeEnabled,
  };
}

function parseTimelineItem(raw: unknown, index: number): PrTimelineItem {
  const item = obj(raw);
  const kind = item.kind === "review" ? "review" : "comment";
  const loc = obj(item.location);
  const locPath = str(loc.path);
  const reviewStateRaw = str(item.reviewState);
  const reviewState =
    reviewStateRaw === "approved" || reviewStateRaw === "changes_requested" || reviewStateRaw === "commented"
      ? reviewStateRaw
      : undefined;
  return {
    id: str(item.id) || `${kind}-${index}`,
    kind,
    author: str(item.author) ?? "unknown",
    body: str(item.body) ?? "",
    createdAt: num(item.createdAt) ?? 0,
    url: str(item.url) ?? "",
    reviewState: kind === "review" ? (reviewState ?? "commented") : undefined,
    location: locPath
      ? {
          path: locPath,
          line: num(loc.line),
          startLine: num(loc.startLine),
          isResolved: typeof loc.isResolved === "boolean" ? loc.isResolved : undefined,
          isOutdated: typeof loc.isOutdated === "boolean" ? loc.isOutdated : undefined,
        }
      : undefined,
  };
}

function parseCheckDetails(raw: unknown): PrCheckDetails | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const d = obj(raw);
  const output = obj(d.output);
  return {
    name: str(d.name) ?? "",
    status: str(d.status) ?? null,
    conclusion: str(d.conclusion) ?? null,
    url: str(d.url) ?? str(d.detailsUrl) ?? null,
    outputTitle: str(output.title) ?? null,
    outputSummary: str(output.summary) ?? null,
    outputText: str(output.text) ?? null,
    annotations: list(d.annotations).map((aRaw) => {
      const a = obj(aRaw);
      return {
        path: str(a.path),
        startLine: num(a.startLine),
        annotationLevel: str(a.annotationLevel),
        message: str(a.message),
      };
    }),
    truncated: d.truncated === true,
  };
}

export function createPullRequestPort(core: CorePort): PullRequestPort {
  const hosts = signal<HostView[]>([]);
  let watching = false;
  const views = () => {
    if (!watching) {
      watching = true;
      queueMicrotask(() => {
        core.onHosts((next) => hosts.set(next));
        hosts.set(core.hosts());
      });
    }
    return hosts();
  };

  const resolve = (workspaceId: string) => {
    const ws = core.tree().workspaces.find((w) => w.key === workspaceId);
    if (!ws) throw failure("not_found", `Unknown workspace ${workspaceId}`);
    return { serverId: ws.serverId, cwd: ws.directory };
  };

  const send = async (serverId: string, method: string, params: Record<string, unknown>) => {
    const clean = JSON.parse(JSON.stringify(params)) as Record<string, unknown>;
    return obj(await core.host(serverId).request(method, clean));
  };

  const hostFeatures = (serverId: string) =>
    views().find((one) => one.serverId === serverId)?.features ?? [];

  return {
    host(serverId) {
      const view = views().find((one) => one.serverId === serverId);
      const features = view?.features ?? [];
      return {
        online: view?.status === "online",
        supportsPrUpdate: features.includes("checkoutPrUpdate"),
        supportsForgeAutoMerge: features.includes("checkoutForgeSetAutoMerge"),
        supportsGithubAutoMerge: features.includes("checkoutGithubSetAutoMerge"),
        supportsCheckDetails:
          features.includes("forgeCheckDetails") || features.includes("githubCheckDetails"),
      };
    },

    async getPrStatus(workspaceId, preferCached) {
      const { serverId, cwd } = resolve(workspaceId);
      const answer = await send(serverId, "checkout.pr.status.request", {
        cwd,
        preferCached,
      });
      return {
        status: parsePrStatus(answer.status),
        forge: str(answer.forge) ?? "github",
        error: prErrorMessage(answer.error),
      };
    },

    async getPrTimeline(workspaceId, input) {
      const { serverId, cwd } = resolve(workspaceId);
      const answer = await send(serverId, "checkout.pr.timeline.request", {
        cwd,
        prNumber: input.prNumber,
        repoOwner: input.repoOwner,
        repoName: input.repoName,
      });
      return {
        prNumber: num(answer.prNumber) ?? input.prNumber,
        items: list(answer.items).map(parseTimelineItem),
        truncated: answer.truncated === true,
        error: prErrorMessage(answer.error),
      };
    },

    async getCheckDetails(workspaceId, input) {
      const { serverId, cwd } = resolve(workspaceId);
      const answer = await send(serverId, "checkout.forge.get_check_details.request", {
        cwd,
        repoOwner: input.repoOwner,
        repoName: input.repoName,
        checkRunId: input.checkRunId,
        workflowRunId: input.workflowRunId,
        changeRequestNumber: input.changeRequestNumber,
      });
      const err = prErrorMessage(answer.error);
      if (err) throw failure("checkout_error", err);
      if (answer.success === false) throw failure("checkout_error", "Failed to load check details.");
      return parseCheckDetails(answer.details);
    },

    async updatePr(workspaceId, expectedUrl, action) {
      const { serverId, cwd } = resolve(workspaceId);
      const answer = await send(serverId, "checkout.pr.update.request", {
        cwd,
        expectedUrl,
        action,
      });
      const err = prErrorMessage(answer.error);
      if (err) throw failure("checkout_error", err);
      if (answer.success === false) throw failure("checkout_error", `Failed to ${action} pull request.`);
    },

    async setAutoMerge(workspaceId, enabled, mergeMethod) {
      const { serverId, cwd } = resolve(workspaceId);
      const features = hostFeatures(serverId);
      const method = features.includes("checkoutForgeSetAutoMerge")
        ? "checkout.forge.set_auto_merge.request"
        : "checkout.github.set_auto_merge.request";
      const answer = await send(serverId, method, {
        cwd,
        enabled,
        mergeMethod: enabled ? mergeMethod : undefined,
      });
      const err = prErrorMessage(answer.error);
      if (err) throw failure("checkout_error", err);
      if (answer.success === false) throw failure("checkout_error", "Failed to update auto-merge.");
    },
  };
}
