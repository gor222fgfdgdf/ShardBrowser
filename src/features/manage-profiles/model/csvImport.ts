// #251: a table of profiles, read and checked before any is made. No imports
// but types, so `node --test` can run it as it is.

/** The columns a table can fill, in the order the dialog lists them. */
export const CSV_FIELDS = ["name", "folder", "tags", "proxy", "notes", "cookies", "template"] as const;
export type CsvField = (typeof CSV_FIELDS)[number];

/** Which column fills each field: its index, or -1 for none. */
export type CsvMapping = Record<CsvField, number>;

/** A table: its header and its rows, each cut to the header's width or padded to it,
 *  and the line of the file each row starts on, as an editor counts them. */
export type CsvTable = { header: string[]; rows: string[][]; lines: number[]; separator: "," | ";" | "\t" };

/** Commas, or tabs or semicolons when the first line holds those and no comma;
 *  quotes as spreadsheets write them. Blank lines are skipped. Throws on a quote never closed. */
export function parseCsv(text: string): CsvTable {
  const body = text.replace(/^\uFEFF/, "");
  const first = body.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  const separator = first.includes("\t") ? "\t" : first.includes(";") && !first.includes(",") ? ";" : ",";
  const records: { cells: string[]; line: number }[] = [];
  let rec: string[] = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let start = 1;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "\n") line++;
    if (quoted) {
      if (c === '"' && body[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
      continue;
    }
    if (c === '"' && cell.trim() === "") { cell = ""; quoted = true; }
    else if (c === separator) { rec.push(cell); cell = ""; }
    else if (c === "\r") { /* CRLF */ }
    else if (c === "\n") { rec.push(cell); records.push({ cells: rec, line: start }); rec = []; cell = ""; start = line; }
    else cell += c;
  }
  if (quoted) throw new Error("a quote in the table is never closed");
  if (cell !== "" || rec.length > 0) { rec.push(cell); records.push({ cells: rec, line: start }); }
  const kept = records.filter((r) => r.cells.some((c) => c.trim() !== ""));
  const header = (kept[0]?.cells ?? []).map((h) => h.trim());
  const rows = kept.slice(1).map((r) => header.map((_, i) => (r.cells[i] ?? "").trim()));
  return { header, rows, lines: kept.slice(1).map((r) => r.line), separator };
}

/** Header words each field is found by, case and spaces aside. */
const ALIASES: Record<CsvField, string[]> = {
  name: ["name", "profile", "profilename", "имя", "название", "профиль", "名称", "名字", "配置"],
  folder: ["folder", "group", "папка", "группа", "文件夹", "分组"],
  tags: ["tags", "tag", "labels", "теги", "тег", "标签"],
  proxy: ["proxy", "прокси", "代理"],
  notes: ["notes", "note", "comment", "description", "заметки", "заметка", "комментарий", "备注"],
  cookies: ["cookies", "cookie", "cookiesfile", "куки", "cookie文件"],
  template: ["template", "шаблон", "模板"],
};

/** Each field's column by its header, when one is named so; -1 otherwise. */
export function autoMap(header: string[]): CsvMapping {
  const norm = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, "");
  const out = Object.fromEntries(CSV_FIELDS.map((f) => [f, -1])) as CsvMapping;
  const used = new Set<number>();
  for (const f of CSV_FIELDS) {
    const i = header.findIndex((h, at) => !used.has(at) && ALIASES[f].includes(norm(h)));
    if (i >= 0) { out[f] = i; used.add(i); }
  }
  return out;
}

/** What the table is checked against: this space as it is now. */
export type CsvContext = {
  profileNames: string[];
  templates: { id: string; name: string }[];
  proxies: { id: string; name: string; host: string; port: number }[];
  tags: { id: string; name: string }[];
};

export type RowProxy = { kind: "none" } | { kind: "saved"; id: string } | { kind: "new"; line: string };
/** A cookies cell: none, the cookies themselves, or a file's name, read once the user picks it. */
export type RowCookies = { kind: "none" } | { kind: "json"; items: unknown[] } | { kind: "file"; name: string };

/** The file a cookies cell names, by its name alone: a picked file is matched by it. */
export function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}
/** Why a row cannot be made, as an i18n key under `csvImport.` and its values. */
export type RowProblem = { key: "noName" | "unknownTemplate" | "badProxy" | "badCookies"; value?: string };

export type PlannedRow = {
  /** The file's line the row starts on, 1-based, as an editor or spreadsheet shows it. */
  line: number;
  name: string;
  folder: string;
  notes: string;
  /** Tag names as written, and those of them this space has no tag for yet. */
  tags: string[];
  newTags: string[];
  tagIds: string[];
  proxy: RowProxy;
  templateId: string | null;
  templateName: string | null;
  cookies: RowCookies;
  problems: RowProblem[];
  /** The name is an existing profile's, or an earlier row's. */
  duplicate: "existing" | "file" | null;
};

/** Tags in one cell: split on semicolons or bars, or commas when the cell has neither. */
export function splitTags(cell: string): string[] {
  const parts = /[;|]/.test(cell) ? cell.split(/[;|]/) : cell.split(",");
  const out: string[] = [];
  for (const p of parts.map((x) => x.trim()).filter(Boolean)) if (!out.some((o) => o.toLowerCase() === p.toLowerCase())) out.push(p);
  return out;
}

/** Looks like a proxy a line can describe: scheme://…, or host:port with or without a login. */
const PROXY_LINE = /^(?:(?:socks5h?|https?):\/\/)?(?:[^\s:@/]+(?::[^\s@/]*)?@)?[A-Za-z0-9.-]+:\d{1,5}(?::[^\s:]+:[^\s:]+)?\/?$/i;

/** Every row as it would be made, with what stops it and whether its name is taken. */
export function planRows(table: CsvTable, map: CsvMapping, ctx: CsvContext): PlannedRow[] {
  const cell = (r: string[], f: CsvField) => (map[f] >= 0 ? (r[map[f]] ?? "").trim() : "");
  const taken = new Set(ctx.profileNames.map((n) => n.trim().toLowerCase()));
  const seen = new Set<string>();
  return table.rows.map((r, i) => {
    const problems: RowProblem[] = [];
    const name = cell(r, "name");
    if (!name) problems.push({ key: "noName" });
    const key = name.toLowerCase();
    const duplicate = !name ? null : taken.has(key) ? "existing" : seen.has(key) ? "file" : null;
    if (name) seen.add(key);

    const tplCell = cell(r, "template");
    const tpl = tplCell ? ctx.templates.find((x) => x.id === tplCell) ?? ctx.templates.find((x) => x.name.trim().toLowerCase() === tplCell.toLowerCase()) : undefined;
    if (tplCell && !tpl) problems.push({ key: "unknownTemplate", value: tplCell });

    const proxyCell = cell(r, "proxy");
    let proxy: RowProxy = { kind: "none" };
    if (proxyCell) {
      const hostPort = /^(?:[a-z0-9]+:\/\/)?(?:[^@]*@)?([^:/]+):(\d+)/i.exec(proxyCell);
      const saved = ctx.proxies.find((p) => p.id === proxyCell)
        ?? ctx.proxies.find((p) => p.name.trim() !== "" && p.name.trim().toLowerCase() === proxyCell.toLowerCase())
        ?? (hostPort && !proxyCell.includes("@") && proxyCell.split(":").length === 2 ? ctx.proxies.find((p) => p.host === hostPort[1] && p.port === Number(hostPort[2])) : undefined);
      if (saved) proxy = { kind: "saved", id: saved.id };
      else if (PROXY_LINE.test(proxyCell)) proxy = { kind: "new", line: proxyCell };
      else problems.push({ key: "badProxy", value: proxyCell });
    }

    const cookieCell = cell(r, "cookies");
    let cookies: RowCookies = { kind: "none" };
    if (cookieCell.startsWith("[")) {
      try {
        const items: unknown = JSON.parse(cookieCell);
        if (Array.isArray(items)) cookies = { kind: "json", items };
        else problems.push({ key: "badCookies" });
      } catch { problems.push({ key: "badCookies" }); }
    } else if (cookieCell) cookies = { kind: "file", name: fileName(cookieCell) };

    const tags = splitTags(cell(r, "tags"));
    const known = (n: string) => ctx.tags.find((x) => x.name.trim().toLowerCase() === n.toLowerCase());
    return {
      line: table.lines[i] ?? i + 2,
      name,
      folder: cell(r, "folder"),
      notes: cell(r, "notes"),
      tags,
      newTags: tags.filter((n) => !known(n)),
      tagIds: tags.map((n) => known(n)?.id).filter((x): x is string => !!x),
      proxy,
      templateId: tpl?.id ?? null,
      templateName: tpl?.name ?? null,
      cookies,
      problems,
      duplicate,
    };
  });
}

/** The rows that will be made: none with a problem, and none with a taken name when those are skipped. */
export function rowsToMake(rows: PlannedRow[], skipDuplicates: boolean): PlannedRow[] {
  return rows.filter((r) => r.problems.length === 0 && !(skipDuplicates && r.duplicate));
}
