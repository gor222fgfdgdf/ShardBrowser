import { useEffect, useMemo, useState } from "react";
import { Button, DialogModal, Switch, Textarea, useLatched } from "@proxyshard/shardx-ui-kit";
import { DownloadIcon } from "../../../shared/icons";
import { useT } from "../../../shared/i18n";
import { useDialogLife } from "../../../shared/lib/useDialogLife";
import { FileTooBig, MB, pickTextFile, pickTextFiles } from "../../../shared/lib/pickFile";
import { toast } from "../../../shared/model/toast";
import { SelectField } from "../../../shared/ui/SelectField";
import { profileCreateFromRow, useProfile, useProfileUi } from "../../../entities/profile";
import { proxyBulkParse, proxySave } from "../../../entities/proxy";
import { nextTagColor, useTags, type Tag } from "../../../entities/tag";
import { tagSave } from "../../../entities/tag/model/api";
import { useTemplates } from "../../../entities/template";
import { autoMap, CSV_FIELDS, parseCsv, planRows, rowsToMake, type CsvField, type CsvMapping, type CsvTable, type PlannedRow, type RowProblem } from "../model/csvImport";

type T = ReturnType<typeof useT>;

/** A field's name over its column picker. */
function fieldLabel(t: T, f: CsvField): string {
  switch (f) {
    case "name": return t("csvImport.fieldName");
    case "folder": return t("csvImport.fieldFolder");
    case "tags": return t("csvImport.fieldTags");
    case "proxy": return t("csvImport.fieldProxy");
    case "notes": return t("csvImport.fieldNotes");
    case "cookies": return t("csvImport.fieldCookies");
    case "template": return t("csvImport.fieldTemplate");
  }
}

/** What stops a row, in words. */
function problemText(t: T, p: RowProblem): string {
  switch (p.key) {
    case "noName": return t("csvImport.problemNoName");
    case "unknownTemplate": return t("csvImport.problemUnknownTemplate", { value: p.value ?? "" });
    case "badProxy": return t("csvImport.problemBadProxy", { value: p.value ?? "" });
    case "badCookies": return t("csvImport.problemBadCookies");
  }
}
/** The most rows the preview draws; all of them are checked and made. */
const PREVIEW_ROWS = 200;

/// "Import from CSV" (#251): a table of profiles, one row each, its columns
/// matched to name, folder, tags, proxy, notes, cookies and template. Every
/// row is checked against this space before any is made, and each profile
/// gets a fingerprint of its own from its template (the default one, or this
/// computer's OS when there is none). Mounted once in the app shell.
export function CsvImportDialog() {
  const open = useProfileUi((s) => s.csvImport);
  const life = useDialogLife(open);
  const shown = useLatched(open || null);
  if (!life.mounted || !shown) return null;
  return <CsvImportBody key={life.session} open={open} />;
}

type Outcome = { made: number; failed: { line: number; name: string; why: string }[]; cookieTrouble: { line: number; name: string; why: string }[] };

function CsvImportBody({ open }: { open: boolean }) {
  const t = useT();
  const close = useProfileUi((s) => s.closeCsvImport);
  const profiles = useProfile((s) => s.profiles);
  const proxies = useProfile((s) => s.proxies);
  const tags = useTags((s) => s.tags);
  const templates = useTemplates((s) => s.templates);
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [map, setMap] = useState<CsvMapping | null>(null);
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // Cookie files the table names, as the user picked them: by file name,
  // the cookies or why they are not (SEC-07: read here, never by path).
  const [cookieFiles, setCookieFiles] = useState<Map<string, { items: unknown[] } | { error: string }>>(new Map());
  useEffect(() => { void useTemplates.getState().load(); }, []);

  const parsed = useMemo((): { table: CsvTable | null; error: string | null } => {
    if (!text.trim()) return { table: null, error: null };
    try { return { table: parseCsv(text), error: null }; } catch (e) { return { table: null, error: e instanceof Error ? e.message : String(e) }; }
  }, [text]);
  const table = parsed.table;
  const mapping = useMemo(() => map ?? (table ? autoMap(table.header) : null), [map, table]);
  const rows = useMemo(
    () => (table && mapping ? planRows(table, mapping, {
      profileNames: profiles.map((p) => p.name),
      templates: templates.map((x) => ({ id: x.id, name: x.name })),
      proxies: proxies.map((p) => ({ id: p.id, name: p.name, host: p.host, port: p.port })),
      tags: tags.map((x) => ({ id: x.id, name: x.name })),
    }) : []),
    [table, mapping, profiles, proxies, tags, templates],
  );
  const todo = rowsToMake(rows, skipDuplicates);
  const namedFiles = [...new Set(rows.flatMap((r) => (r.cookies.kind === "file" ? [r.cookies.name] : [])))];
  const filesMissing = namedFiles.filter((n) => !cookieFiles.has(n)).length;
  const withProblems = rows.filter((r) => r.problems.length > 0).length;
  const duplicates = rows.filter((r) => r.duplicate).length;

  const load = (next: string, name: string | null) => { setText(next); setFileName(name); setMap(null); setOutcome(null); };
  const pick = async () => {
    try {
      const picked = await pickTextFile({ accept: ".csv,.tsv,.txt,text/csv,text/tab-separated-values", maxBytes: 10 * MB });
      if (picked) load(picked.text, picked.name);
    } catch (e) {
      toast.fail({ title: t("csvImport.readFailed"), detail: e instanceof FileTooBig ? e.message : e });
    }
  };

  const pickCookies = async () => {
    try {
      const picked = await pickTextFiles({ accept: ".json,application/json,.txt", maxBytes: 5 * MB });
      if (picked.length === 0) return;
      const next = new Map(cookieFiles);
      for (const f of picked) {
        try {
          const items: unknown = JSON.parse(f.text);
          next.set(f.name, Array.isArray(items) ? { items } : { error: t("csvImport.problemBadCookies") });
        } catch { next.set(f.name, { error: t("csvImport.problemBadCookies") }); }
      }
      setCookieFiles(next);
    } catch (e) {
      toast.fail({ title: t("csvImport.readFailed"), detail: e instanceof FileTooBig ? e.message : e });
    }
  };

  const run = async () => {
    if (todo.length === 0) return;
    setBusy({ done: 0, total: todo.length });
    const result: Outcome = { made: 0, failed: [], cookieTrouble: [] };
    // New tags first, once each: a row's profile is tagged with ids the space has.
    const tagIds = new Map(tags.map((x) => [x.name.trim().toLowerCase(), x.id]));
    const made: Tag[] = [];
    for (const name of new Set(todo.flatMap((r) => r.newTags))) {
      if (tagIds.has(name.toLowerCase())) continue;
      try {
        // As the tag store makes one; a team may answer another id, and that one is kept.
        const tag = await tagSave({ id: `t-${Math.random().toString(36).slice(2, 10)}`, name, color: nextTagColor([...tags, ...made]) });
        made.push(tag);
        tagIds.set(name.toLowerCase(), tag.id);
      } catch (e) { toast.fail({ title: t("csvImport.tagFailed", { name }), detail: e }); }
    }
    // A proxy line is saved once, however many rows name it.
    const newProxies = new Map<string, string>();
    const arrived: string[] = [];
    for (const [i, r] of todo.entries()) {
      try {
        let proxyId: string | null = null;
        if (r.proxy.kind === "saved") proxyId = r.proxy.id;
        else if (r.proxy.kind === "new") {
          proxyId = newProxies.get(r.proxy.line) ?? null;
          if (!proxyId) {
            const [entry] = await proxyBulkParse(r.proxy.line, "socks5");
            if (!entry) throw new Error(t("csvImport.problemBadProxy", { value: r.proxy.line }));
            proxyId = (await proxySave(entry)).id;
            newProxies.set(r.proxy.line, proxyId);
          }
        }
        let cookies: unknown[] | null = null;
        if (r.cookies.kind === "json") cookies = r.cookies.items;
        else if (r.cookies.kind === "file") {
          const file = cookieFiles.get(r.cookies.name);
          if (file && "items" in file) cookies = file.items;
          else result.cookieTrouble.push({ line: r.line, name: r.name, why: file ? `${r.cookies.name}: ${file.error}` : t("csvImport.cookieFileNotChosen", { file: r.cookies.name }) });
        }
        const done = await profileCreateFromRow({
          name: r.name,
          notes: r.notes,
          folder: r.folder,
          proxy_id: proxyId,
          tags: r.tags.map((n) => tagIds.get(n.toLowerCase())).filter((x): x is string => !!x),
          template_id: r.templateId,
          cookies,
        });
        result.made++;
        arrived.push(done.profile.id);
        if (done.cookies_error) result.cookieTrouble.push({ line: r.line, name: r.name, why: done.cookies_error });
      } catch (e) {
        result.failed.push({ line: r.line, name: r.name, why: e instanceof Error ? e.message : String(e) });
      }
      setBusy({ done: i + 1, total: todo.length });
    }
    setBusy(null);
    await useProfile.getState().reload();
    useProfile.getState().noteArrived(arrived);
    void useTags.getState().reload();
    if (result.made > 0) toast.ok(result.made === 1 ? t("csvImport.madeOne") : t("csvImport.madeMany", { n: result.made }));
    if (result.failed.length === 0 && result.cookieTrouble.length === 0) close();
    else setOutcome(result);
  };

  const columns = table?.header ?? [];
  const columnOptions = [{ value: -1, label: t("csvImport.columnNone") }, ...columns.map((h, i) => ({ value: i, label: h || t("csvImport.columnNumber", { n: i + 1 }) }))];
  const confirmLabel = busy
    ? t("csvImport.making", { done: busy.done, total: busy.total })
    : todo.length === 1 ? t("csvImport.makeOne") : t("csvImport.makeMany", { n: todo.length });
  const note = !table
    ? undefined
    : mapping && mapping.name < 0 ? t("csvImport.needsName")
    : todo.length === 0 ? t("csvImport.nothingToMake")
    : undefined;

  return (
    <DialogModal
      open={open}
      onClose={close}
      dirty={!!text.trim() && !outcome}
      size="lg"
      icon={<DownloadIcon className="size-3.5" />}
      title={t("csvImport.title")}
      confirmLabel={confirmLabel}
      onConfirm={() => { void run(); }}
      isLoading={!!busy}
      isDisabled={!table || todo.length === 0 || !!busy}
      footerNote={note}
      cancelLabel={outcome ? t("csvImport.done") : t("csvImport.cancel")}
      onCancel={close}
    >
      <div className="flex flex-col gap-4 py-4">
        <div className="flex items-center gap-2">
          <Button variant="neutral" mode="stroke" size="xsmall" onClick={() => void pick()}>{t("csvImport.chooseFile")}</Button>
          <span className="min-w-0 truncate text-secondary text-text-sub-600">{fileName ?? t("csvImport.orPaste")}</span>
        </div>
        <Textarea
          aria-label={t("csvImport.tableLabel")}
          className="mono"
          rows={5}
          spellCheck={false}
          value={text}
          placeholder={"name,folder,tags,proxy,notes\nShop 1,Shops,Warm; EU,socks5://user:pass@1.2.3.4:1080,First account"}
          error={parsed.error ?? undefined}
          onChange={(e) => load(e.target.value, null)}
        />
        {table && mapping && (
          <>
            <div className="grid grid-cols-4 gap-2">
              {CSV_FIELDS.map((f) => (
                <SelectField<number>
                  key={f}
                  label={fieldLabel(t, f)}
                  value={mapping[f]}
                  options={columnOptions}
                  onChange={(v) => setMap({ ...mapping, [f]: v })}
                />
              ))}
            </div>
            <p className="m-0 text-help text-text-soft-400">{t("csvImport.help")}</p>
            <Switch label={t("csvImport.skipDuplicates")} checked={skipDuplicates} onChange={setSkipDuplicates} />
            <p data-csv-summary className="m-0 text-secondary text-text-sub-600">
              {t("csvImport.summary", { rows: rows.length, ok: todo.length, problems: withProblems, duplicates })}
            </p>
            {namedFiles.length > 0 && (
              <div className="flex items-center gap-2">
                <Button variant="neutral" mode="stroke" size="xsmall" onClick={() => void pickCookies()}>{t("csvImport.chooseCookieFiles")}</Button>
                <span data-csv-cookie-files className="min-w-0 text-secondary text-text-sub-600">
                  {filesMissing === 0 ? t("csvImport.cookieFilesAll") : t("csvImport.cookieFilesMissing", { missing: filesMissing, n: namedFiles.length })}
                </span>
              </div>
            )}
            <Preview rows={rows.slice(0, PREVIEW_ROWS)} skipDuplicates={skipDuplicates} cookieFiles={cookieFiles} />
            {rows.length > PREVIEW_ROWS && <p className="m-0 text-help text-text-soft-400">{t("csvImport.moreRows", { n: rows.length - PREVIEW_ROWS })}</p>}
          </>
        )}
        {outcome && (
          <div role="alert" className="flex flex-col gap-1 text-secondary">
            {outcome.failed.map((f) => (
              <p key={`f${f.line}`} className="m-0 text-error-text">{t("csvImport.rowFailed", { line: f.line, name: f.name, why: f.why })}</p>
            ))}
            {outcome.cookieTrouble.map((f) => (
              <p key={`c${f.line}`} className="m-0 text-warning-text">{t("csvImport.rowCookiesFailed", { line: f.line, name: f.name, why: f.why })}</p>
            ))}
          </div>
        )}
      </div>
    </DialogModal>
  );
}

/** The rows as they will be made: a row with a problem, or a taken name that is skipped, says so. */
function Preview({ rows, skipDuplicates, cookieFiles }: { rows: PlannedRow[]; skipDuplicates: boolean; cookieFiles: Map<string, { items: unknown[] } | { error: string }> }) {
  const t = useT();
  const status = (r: PlannedRow): { text: string; tone: string } => {
    if (r.problems.length > 0) return { text: r.problems.map((p) => problemText(t, p)).join(" "), tone: "text-error-text" };
    if (r.duplicate) {
      const text = r.duplicate === "existing" ? t("csvImport.duplicateExisting") : t("csvImport.duplicateFile");
      return { text: skipDuplicates ? t("csvImport.skipped", { why: text }) : text, tone: "text-warning-text" };
    }
    const file = r.cookies.kind === "file" ? cookieFiles.get(r.cookies.name) : undefined;
    const extra = [
      r.proxy.kind === "new" ? t("csvImport.newProxy") : null,
      r.newTags.length ? t("csvImport.newTags", { names: r.newTags.join(", ") }) : null,
    ].filter(Boolean).join(" ");
    // A cookies file not picked, or not cookies: the profile is made without them.
    if (r.cookies.kind === "file" && !(file && "items" in file)) {
      const why = file ? `${r.cookies.name}: ${file.error}` : t("csvImport.cookieFileNotChosen", { file: r.cookies.name });
      return { text: [extra, why].filter(Boolean).join(" "), tone: "text-warning-text" };
    }
    return { text: extra || t("csvImport.ready"), tone: "text-text-sub-600" };
  };
  return (
    <div className="max-h-[260px] overflow-auto rounded-control border border-stroke-soft-200">
      <table aria-label={t("csvImport.previewLabel")} className="w-full border-collapse text-secondary">
        <thead className="sticky top-0 bg-bg-raised text-left text-text-sub-600">
          <tr>
            <th scope="col" className="px-2 py-1 font-medium tabular-nums">{t("csvImport.colLine")}</th>
            <th scope="col" className="px-2 py-1 font-medium">{t("csvImport.fieldName")}</th>
            <th scope="col" className="px-2 py-1 font-medium">{t("csvImport.fieldFolder")}</th>
            <th scope="col" className="px-2 py-1 font-medium">{t("csvImport.fieldTemplate")}</th>
            <th scope="col" className="px-2 py-1 font-medium">{t("csvImport.colStatus")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const s = status(r);
            return (
              <tr key={r.line} data-csv-line={r.line} className="border-t border-stroke-soft-200">
                <td className="px-2 py-1 tabular-nums text-text-soft-400">{r.line}</td>
                <td className="px-2 py-1 text-text-strong-950">{r.name}</td>
                <td className="px-2 py-1">{r.folder}</td>
                <td className="px-2 py-1">{r.templateName ?? t("csvImport.defaultTemplate")}</td>
                <td className={`px-2 py-1 ${s.tone}`}>{s.text}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
