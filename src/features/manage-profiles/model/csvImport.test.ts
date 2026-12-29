// node --test: a table of profiles read and checked before any is made (#251).
import { test } from "node:test";
import assert from "node:assert/strict";
import { autoMap, fileName, parseCsv, planRows, rowsToMake, splitTags, type CsvContext } from "./csvImport.ts";

const ctx: CsvContext = {
  profileNames: ["Shop 1"],
  templates: [{ id: "pt-1", name: "Windows warm" }],
  proxies: [{ id: "px-1", name: "US main", host: "1.2.3.4", port: 8080 }],
  tags: [{ id: "t1", name: "Warm" }],
};

test("a spreadsheet's table reads by its own separator, quotes and all", () => {
  const t = parseCsv('\uFEFFName,Notes\r\n"Shop 2","first, ""then"""\r\n\r\nShop 3\r\n');
  assert.deepEqual(t.header, ["Name", "Notes"]);
  assert.deepEqual(t.rows, [["Shop 2", 'first, "then"'], ["Shop 3", ""]]);
  // The line a row starts on, past blank lines and a cell that spans two.
  assert.deepEqual(t.lines, [2, 4]);
  assert.deepEqual(parseCsv('name,notes\n"A","two\nlines"\nB,x').lines, [2, 4]);
  assert.equal(parseCsv("name\tfolder\nA\tB").rows[0][1], "B");
  assert.equal(parseCsv("name;folder\nA;B").separator, ";");
  assert.throws(() => parseCsv('name\n"A'), /never closed/);
});

test("columns are found by their names, in English, Russian or Chinese", () => {
  const map = autoMap(["Profile name", "Папка", "Tags", "PROXY", "comment", "cookies_file", "模板", "other"]);
  assert.deepEqual(map, { name: 0, folder: 1, tags: 2, proxy: 3, notes: 4, cookies: 5, template: 6 });
  assert.equal(autoMap(["x"]).name, -1);
});

test("each row says what stops it, and whether its name is taken", () => {
  const table = parseCsv([
    "name,folder,tags,proxy,template,cookies",
    "Shop 1,Shops,Warm,US main,Windows warm,",
    "Shop 2,Shops,Warm; New one,socks5://u:p@5.6.7.8:1080,pt-1,/tmp/c.json",
    "Shop 2,,,,Nope,",
    ",,,not a proxy,,[oops",
    'Shop 4,,,1.2.3.4:8080,,"[{""name"":""a"",""value"":""b"",""domain"":"".x.com""}]"',
  ].join("\n"));
  const rows = planRows(table, autoMap(table.header), ctx);
  assert.equal(rows[0].duplicate, "existing");
  assert.deepEqual(rows[0].proxy, { kind: "saved", id: "px-1" });
  assert.equal(rows[0].templateId, "pt-1");
  assert.deepEqual(rows[0].tagIds, ["t1"]);

  assert.equal(rows[1].duplicate, null);
  assert.deepEqual(rows[1].tags, ["Warm", "New one"]);
  assert.deepEqual(rows[1].newTags, ["New one"]);
  assert.deepEqual(rows[1].proxy, { kind: "new", line: "socks5://u:p@5.6.7.8:1080" });
  assert.deepEqual(rows[1].cookies, { kind: "file", name: "c.json" });
  assert.equal(rows[1].line, 3);

  assert.equal(rows[2].duplicate, "file");
  assert.deepEqual(rows[2].problems, [{ key: "unknownTemplate", value: "Nope" }]);

  assert.deepEqual(rows[3].problems.map((p) => p.key), ["noName", "badProxy", "badCookies"]);
  // A saved proxy by its host and port.
  assert.deepEqual(rows[4].proxy, { kind: "saved", id: "px-1" });
  assert.equal(rows[4].cookies.kind, "json");

  assert.deepEqual(rowsToMake(rows, true).map((r) => r.name), ["Shop 2", "Shop 4"]);
  assert.deepEqual(rowsToMake(rows, false).map((r) => r.name), ["Shop 1", "Shop 2", "Shop 4"]);
});

test("a cookies file is known by its name, from either kind of path", () => {
  assert.equal(fileName("C:\\Users\\me\\shop.json"), "shop.json");
  assert.equal(fileName("/home/me/shop.json"), "shop.json");
  assert.equal(fileName("shop.json"), "shop.json");
});

test("tags split on semicolons or bars first, commas only without them", () => {
  assert.deepEqual(splitTags("a; b | c"), ["a", "b", "c"]);
  assert.deepEqual(splitTags("a, b"), ["a", "b"]);
  assert.deepEqual(splitTags("x; X; "), ["x"]);
});
