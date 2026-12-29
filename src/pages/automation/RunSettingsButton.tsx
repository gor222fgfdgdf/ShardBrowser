import { useId, useRef, useState } from "react";
import { Button, Popover, Textarea } from "@proxyshard/shardx-ui-kit";
import type { RunSettings, RunTarget } from "../../entities/automation";
import { useFolders } from "../../entities/profile";
import { useTags } from "../../entities/tag";
import { ChevronDownIcon } from "../../shared/icons";
import { useT } from "../../shared/i18n";
import { NumField } from "../../shared/ui/NumField";
import { SelectField } from "../../shared/ui/SelectField";

type T = ReturnType<typeof useT>;

/** A run's length in the app's duration words: "6 h", "45 min", "1 h 30 min". */
function hoursText(t: T, hours: number): string {
  const total = Math.round(hours * 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (m === 0) return t("format.durationHours", { h });
  return h === 0 ? t("format.durationMinutes", { m }) : t("format.durationHoursMinutes", { h, m });
}

/** How long the run goes, in the editor's words without its threads: "runs for 6 h", "3 loops", "runs until stopped". */
export function runPhrase(t: T, run: RunSettings): string {
  if (run.loops > 0) return run.loops === 1 ? t("projectEditor.loopsOne") : t("projectEditor.loopsMany", { n: run.loops });
  if (run.hours > 0) return t("automation.runsFor", { hours: hoursText(t, run.hours) });
  return t("automation.runsUntilStopped");
}

/** What the run does, in one line: "Threads 1, runs for 6 h" or "Threads 2, 3 loops". */
export function runSummary(t: T, run: RunSettings): string {
  if (run.loops > 0) {
    const loops = run.loops === 1 ? t("projectEditor.loopsOne") : t("projectEditor.loopsMany", { n: run.loops });
    return t("projectEditor.runSummaryLoops", { threads: run.threads, loops });
  }
  // Loops 0 and no hours: the runner keeps going until it is stopped.
  if (run.hours > 0) return t("projectEditor.runSummaryHours", { threads: run.threads, hours: hoursText(t, run.hours) });
  return t("projectEditor.runSummaryForever", { threads: run.threads });
}

type TargetKind = "steps" | "folder" | "tag" | "table" | "list";

/** Which kind of target a saved one is; the editor sets one kind at a time, the API may set several. */
export function targetKind(target: RunTarget | undefined): TargetKind {
  if (target?.data?.trim()) return "table";
  if (target?.folder?.trim()) return "folder";
  if (target?.tag?.trim()) return "tag";
  if (target?.profiles?.some((p) => p.trim())) return "list";
  return "steps";
}

/** The rows of a target's table, its header aside. */
function tableRows(data: string): number {
  return Math.max(0, data.split(/\r?\n/).filter((l) => l.trim() !== "").length - 1);
}

/** What a run goes over, in a few words: "Folder “Shops”", "Tag “Warm”", "12 rows". Null when the steps pick. */
export function targetPhrase(t: T, target: RunTarget | undefined, tagName: (id: string) => string): string | null {
  switch (targetKind(target)) {
    case "table": return t("projectEditor.targetTableRows", { n: tableRows(target!.data!) });
    case "folder": return t("projectEditor.targetFolderNamed", { name: target!.folder!.trim() });
    case "tag": return t("projectEditor.targetTagNamed", { name: tagName(target!.tag!.trim()) });
    case "list": return t("projectEditor.targetListCount", { n: target!.profiles!.filter((p) => p.trim()).length });
    default: return null;
  }
}

/// Threads, Loops and Hours behind one button in the editor's header: the
/// button says what the run does, the popover holds the fields — and which
/// profiles the run goes over (#252).
export function RunSettingsButton({ run, onChange, readOnly = false }: { run: RunSettings; onChange: (next: Partial<RunSettings>) => void; readOnly?: boolean }) {
  const t = useT();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const folders = useFolders();
  const tags = useTags((s) => s.tags);
  const tagName = (key: string) => tags.find((x) => x.id === key)?.name ?? key;
  const over = targetPhrase(t, run.target, tagName);
  const kind = targetKind(run.target);
  const dataHelp = useId();
  // One kind at a time from here; the first of a kind is picked so the run names something.
  const setKind = (k: TargetKind) => {
    if (k === kind) return;
    const target: RunTarget | undefined =
      k === "folder" ? { folder: folders[0] ?? "" }
      : k === "tag" ? { tag: tags[0]?.id ?? "" }
      : k === "table" ? { data: "profile\n" }
      : k === "list" ? run.target
      : undefined;
    onChange({ target });
  };
  const kinds: { value: TargetKind; label: string }[] = [
    { value: "steps", label: t("projectEditor.targetSteps") },
    { value: "folder", label: t("projectEditor.targetFolder") },
    { value: "tag", label: t("projectEditor.targetTag") },
    { value: "table", label: t("projectEditor.targetTable") },
    // Set through the local API only: shown, kept, not made here.
    ...(kind === "list" ? [{ value: "list" as const, label: t("projectEditor.targetList") }] : []),
  ];
  return (
    <>
      <Button
        ref={anchor}
        variant="neutral" mode="stroke" size="xsmall"
        className="tabular-nums"
        rightIcon={<ChevronDownIcon className="size-3.5" />}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {over ? t("projectEditor.runSummaryOver", { over, run: runSummary(t, run) }) : runSummary(t, run)}
      </Button>
      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={anchor}
        align="end"
        aria-label={t("projectEditor.runSettings")}
        className={kind === "table" ? "w-[360px] p-3" : "w-[260px] p-3"}
      >
        {/* `readOnly`: shown, not changed (a team's project without Edit). */}
        <fieldset disabled={readOnly} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
          <div className="grid grid-cols-2 gap-2">
            <NumField label={t("projectEditor.threads")} value={run.threads} min={1} max={64} onChange={(v) => onChange({ threads: v })} />
            <NumField label={t("projectEditor.loops")} value={run.loops} min={0} onChange={(v) => onChange({ loops: v })} />
          </div>
          {run.loops === 0 && (
            <NumField label={t("projectEditor.hours")} value={run.hours} min={0} decimals={2} onChange={(v) => onChange({ hours: v })} />
          )}
          <p className="m-0 text-help text-text-soft-400">{t("projectEditor.loopsHelp")}</p>
          <SelectField label={t("projectEditor.targetLabel")} value={kind} options={kinds} onChange={setKind} />
          {kind === "folder" && (
            <SelectField
              aria-label={t("projectEditor.targetFolder")}
              value={run.target?.folder ?? ""}
              placeholder={t("projectEditor.targetNoFolders")}
              options={folders.map((f) => ({ value: f, label: f }))}
              onChange={(folder) => onChange({ target: { folder } })}
            />
          )}
          {kind === "tag" && (
            <SelectField
              aria-label={t("projectEditor.targetTag")}
              value={run.target?.tag ?? ""}
              placeholder={t("projectEditor.targetNoTags")}
              options={tags.map((x) => ({ value: x.id, label: x.name }))}
              onChange={(tag) => onChange({ target: { tag } })}
            />
          )}
          {kind === "table" && (
            <Textarea
              aria-label={t("projectEditor.targetTable")}
              aria-describedby={dataHelp}
              className="mono"
              rows={6}
              spellCheck={false}
              value={run.target?.data ?? ""}
              placeholder={"profile,email\nShop 1,a@example.com"}
              onChange={(e) => onChange({ target: { data: e.target.value } })}
            />
          )}
          {kind !== "steps" && (
            <p id={dataHelp} className="m-0 text-help text-text-soft-400">
              {kind === "table" ? t("projectEditor.targetTableHelp") : t("projectEditor.targetHelp")}
            </p>
          )}
        </fieldset>
      </Popover>
    </>
  );
}
