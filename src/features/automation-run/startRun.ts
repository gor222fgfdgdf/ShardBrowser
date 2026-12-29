import { automationRun, type Project, type RunState, type RunTarget } from "../../entities/automation";
import { profileList } from "../../entities/profile/model/api";
import type { ProfileMeta } from "../../entities/profile/model/types";
import { confirmDirect, isProtected, lockedRefusal, proxyMissing, useProfile, useProfileUi } from "../../entities/profile";
import { proxyList } from "../../entities/proxy";
import { tagList, type TagState } from "../../entities/tag/model/api";
import { t } from "../../shared/i18n";
import { toast } from "../../shared/model/toast";
import { isUnreviewed, markReviewed, reviewLines, type ReviewLine } from "../automation-review";

/// What a project's first Run must show before it starts (SEC-02): the lines
/// of an imported project that reaches beyond the page, or null when there is
/// nothing to show (the project is then marked reviewed).
export function reviewBeforeRun(project: Project): ReviewLine[] | null {
  if (!isUnreviewed(project.id)) return null;
  const lines = reviewLines(project.blocks, project.rules ?? []);
  if (lines.length > 0) return lines;
  markReviewed(project.id);
  return null;
}

/// The saved profiles a run will open: the `id` of each enabled "Use profile"
/// step. `project.run.profiles` is NOT it — the runner ignores that field
/// (runner.rs: kept only by projects saved before profiles became steps), and
/// nothing in the UI can clear it, so going by it would refuse a run over a
/// profile the run never opens. An id built from a variable can't be known
/// before the run and is left to the runner.
function profilesUsed(project: Project): string[] {
  const ids = project.blocks
    .filter((b) => b.enabled && b.kind === "profile.use")
    .map((b) => b.params?.id)
    .filter((id): id is string => typeof id === "string" && id !== "" && !id.includes("{"));
  return [...new Set(ids)];
}

/// The profiles a run's target names (#252), as far as this window can tell:
/// the runner resolves it again and says what it cannot find.
export function profilesTargeted(target: RunTarget | undefined, fresh: ProfileMeta[], tags: TagState | null): ProfileMeta[] {
  if (!target) return [];
  const byKey = (key: string) => {
    const k = key.trim();
    const named = fresh.filter((p) => p.name.trim() === k);
    return fresh.find((p) => p.id === k) ?? (named.length === 1 ? named[0] : undefined);
  };
  const out = new Map<string, ProfileMeta>();
  const add = (p: ProfileMeta | undefined) => { if (p && !out.has(p.id)) out.set(p.id, p); };
  const rows = (target.data ?? "").split(/\r?\n/).filter((l) => l.trim() !== "");
  if (rows.length > 1) {
    const sep = rows[0].includes("\t") ? "\t" : rows[0].includes(";") && !rows[0].includes(",") ? ";" : ",";
    const col = rows[0].split(sep).findIndex((h) => h.trim().replace(/^"|"$/g, "").toLowerCase() === "profile");
    if (col >= 0) for (const r of rows.slice(1)) add(byKey((r.split(sep)[col] ?? "").replace(/^\s*"|"\s*$/g, "")));
  }
  for (const key of target.profiles ?? []) add(byKey(key));
  const folder = target.folder?.trim();
  if (folder) for (const p of fresh) if (p.folder === folder) add(p);
  const tag = target.tag?.trim();
  if (tag && tags) {
    const id = tags.tags.find((x) => x.id === tag)?.id ?? tags.tags.find((x) => x.name.trim().toLowerCase() === tag.toLowerCase())?.id;
    if (id) for (const p of fresh) if ((p.tags ?? tags.by_profile[p.id] ?? []).includes(id)) add(p);
  }
  return [...out.values()];
}

/// Starts a project's run, from the editor or from the list. A project that
/// opens a profile whose proxy was deleted must not run it on this computer's
/// own IP (IFACE-01, backend B1): same notice and fix as every other Start
/// path. The profiles and proxies are read fresh at Run, not from a list loaded
/// earlier, which may not have arrived yet or may miss a proxy deleted since;
/// when they can't be read, nothing runs.
/// `retryFailed` runs only the profiles `lastRun` failed on (#252).
export async function startProjectRun(project: Project, opts: { retryFailed?: boolean; lastRun?: Pick<RunState, "workers"> | null } = {}): Promise<void> {
  let fresh: ProfileMeta[];
  let proxies: { id: string }[];
  let tags: TagState | null;
  try {
    [fresh, proxies, tags] = await Promise.all([profileList(), proxyList(), project.run.target?.tag ? tagList() : Promise.resolve(null)]);
  } catch (e) {
    toast.fail({ title: t("projectEditor.runFailed", { name: project.name }), detail: e });
    return;
  }
  const failedIds = new Set((opts.lastRun?.workers ?? []).filter((w) => w.status === "failed").map((w) => w.profile_id));
  const named = opts.retryFailed ? fresh.filter((p) => failedIds.has(p.id)) : profilesTargeted(project.run.target, fresh, tags);
  const targets = [...profilesUsed(project).map((id) => fresh.find((p) => p.id === id)), ...named]
    .filter((p, i, all): p is ProfileMeta => !!p && all.findIndex((q) => q?.id === p.id) === i);
  // A run never opens a protected profile (the runner refuses it): said before anything starts.
  const locked = targets.find(isProtected);
  if (locked) {
    toast.fail({ title: t("projectEditor.runFailed", { name: project.name }), detail: `${locked.name}: ${lockedRefusal(locked)}` });
    return;
  }
  const missing = targets.filter((p) => proxyMissing(p, proxies));
  if (missing.length > 0) {
    toast.err(
      missing.length === 1
        ? t("useProfile.proxyMissingStart", { name: missing[0].name })
        : t("useProfile.proxyMissingStartMany", { n: missing.length }),
      {
        action: {
          label: missing.length === 1 ? t("useProfile.assignProxy") : t("useProfile.assignProxies"),
          run: () => useProfileUi.getState().openAssign(missing.map((p) => p.id)),
        },
      },
    );
    return;
  }
  // The same O9a question as every Start: a Run is all-or-nothing, so
  // anything but "start" means nothing runs (Cancel, Esc alike; Assign opens
  // the Assign proxies flow, for the profiles in the run with no proxy).
  // `allowSkip: false` because a run can't start a subset of its profiles.
  const choice = await confirmDirect(useProfile.getState, targets, { allowSkip: false });
  if (choice === "assign") { useProfileUi.getState().openAssign(targets.filter((p) => !p.proxy_id).map((p) => p.id)); return; }
  if (choice !== "start") return;
  await automationRun(project.id, opts.retryFailed).catch((e) => toast.fail({ title: t("projectEditor.runFailed", { name: project.name }), detail: e }));
}
