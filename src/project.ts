import * as fs from "node:fs";
import { resolve, relative, join, sep, dirname, isAbsolute } from "node:path";
import { execFileSync } from "node:child_process";
import type { Config, Epic } from "./types.js";

export const home = resolve(import.meta.dirname, "..");
export const read = (file: string) =>
  fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
export const json = (file: string) => JSON.parse(read(file));
export const pretty = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
export function command(bin: string, ...args: string[]) {
  return execFileSync(bin, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    timeout: 90000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" },
  }).trim();
}
export const git = (...args: string[]) => command("git", ...args);
export const current = () => git("branch", "--show-current");
export function ensure(ok: unknown, msg: string): asserts ok {
  if (!ok) throw new Error(msg);
}
export function local(file: string) {
  const rel = relative(process.cwd(), resolve(file));
  ensure(
    rel && !isAbsolute(rel) && !rel.split(sep).includes(".."),
    "Ожидался путь внутри проекта: " + file,
  );
  let p = process.cwd();
  for (const part of rel.split(sep)) {
    p = join(p, part);
    const st = fs.lstatSync(p, { throwIfNoEntry: false });
    ensure(!st?.isSymbolicLink(), "Недопустимая ссылка: " + p);
  }
  return p;
}
export function scratch(dir: string) {
  const path = local("tmp/" + dir);
  fs.mkdirSync(path, { recursive: true });
  return path;
}
export function checkTmp() {
  local("tmp");
  ensure(!git("ls-files", "--", "tmp"), "В tmp уже есть отслеживаемые файлы.");
  ensure(
    git("check-ignore", "--", "tmp/probe.txt"),
    "Добавьте /tmp/ в .gitignore",
  );
}
export function init(dry: boolean, idea?: string, nodeReporter = false) {
  let existing = false;
  try {
    const top = git("rev-parse", "--show-toplevel");
    existing = true;
    ensure(relative(top, process.cwd()) === "", "Запустите из корня " + top);
  } catch (e) {
    if (existing || fs.existsSync(".git")) throw e;
  }
  const base = existing ? git("symbolic-ref", "--short", "HEAD") : "main";
  if (existing)
    ensure(!git("ls-files", "--", "tmp"), "Каталог tmp занят исходниками");
  const tmp = local("tmp");
  ensure(
    !fs.existsSync(tmp) || fs.statSync(tmp).isDirectory(),
    "tmp не каталог",
  );
  const files: Record<string, string> = {};
  const add = (name: string, text: string) => {
    if (!fs.existsSync(local(name))) files[name] = text;
  };
  const agents = read(join(home, "templates/AGENTS.md"));
  add("AGENTS.md", agents);
  if (fs.existsSync("AGENTS.md") && !read("AGENTS.md").includes("rcore"))
    console.log(
      "Существующий AGENTS.md оставлен без изменений. См. rcore skill start",
    );
  const config = json(join(home, "templates/config.json"));
  config.git.base = base;
  add(".rcore/config.json", pretty(config));
  for (const name of [
    "rcore.md",
    "rules/workflow.md",
    "rules/git.md",
    "rules/testing.md",
    "rules/frontend.md",
    "rules/backend.md",
  ]) {
    add("docs/" + name, read(join(home, "templates/docs", name)));
  }
  if (nodeReporter) {
    add(
      ".rcore/node-reporter.mjs",
      read(join(home, "templates/node-reporter.mjs")),
    );
  }
  add(
    "docs/roadmap.md",
    "# Дорожная карта\n\nОпишите проверяемые результаты эпиков и порядок приёмки.\n",
  );
  add(
    "docs/epics/E01.example.json",
    read(join(home, "templates/E01.example.json")),
  );
  if (idea) {
    const target = "docs/ideas/mvp.md";
    const value = read(idea);
    ensure(
      !fs.existsSync(local(target)) || value === read(target),
      "docs/ideas/mvp.md уже существует",
    );
    add(target, value);
  }
  const ignore = local(".gitignore");
  const lines = fs.existsSync(ignore) ? read(ignore) : "";
  const append = !lines.split(/\r?\n/).includes("/tmp/");
  console.log(
    pretty({
      dry,
      base,
      gitInit: !existing,
      create: Object.keys(files),
      appendIgnore: append,
    }),
  );
  if (dry) return;
  if (!existing) git("init", "-b", "main");
  if (append)
    fs.appendFileSync(
      ignore,
      (lines && !lines.endsWith("\n") ? "\n" : "") + "/tmp/\n",
    );
  checkTmp();
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(dirname(name), { recursive: true });
    fs.writeFileSync(name, text, { flag: "wx" });
  }
  scratch("");
  console.log(
    [
      "rcore подключён. Памятка проекта — docs/rcore.md.",
      "Orca: rcore prompt | Set-Clipboard  (PowerShell)",
      "Другой агент: попросите прочитать docs/rcore.md и выполнить rcore skill start.",
      "Перед запуском подготовьте docs/epics/E01.json, подключите тесты в .rcore/config.json и выполните rcore doctor E01.",
      "Работа и публикация автоматически не запускаются.",
    ].join("\n"),
  );
}

function strings(a: unknown): a is string[] {
  return Array.isArray(a) && a.every((s) => typeof s === "string" && s.trim());
}
const cmd = (a: unknown) => strings(a) && a.length > 0;
export function config(): Config {
  const c: Config = json(local(".rcore/config.json"));
  ensure(
    c.runner === "codex" || cmd(c.runner),
    'runner = "codex" или массив команды',
  );
  ensure(
    ["local", "github"].includes(c.git.mode) &&
      /^[a-zA-Z0-9._/-]+$/.test(c.git.prefix),
    "git.mode/prefix",
  );
  for (const b of [c.git.base, c.git.prefix + "E01"])
    git("check-ref-format", "--branch", b);
  ensure(
    c.git.prefix.includes("/") && !c.git.prefix.startsWith("-"),
    "Нужен префикс ветки с /",
  );
  for (const k of ["sessions", "minutes", "tokens", "timeoutSeconds"] as const)
    ensure(
      Number.isSafeInteger(c.limits[k]) && c.limits[k] > 0,
      "Задайте положительный limits." + k,
    );
  ensure(
    Array.isArray(c.checks) && c.checks.some((x) => x.tests === true),
    "Нужна минимум одна обязательная проверка tests:true с отчётом.",
  );
  for (const x of c.checks) {
    ensure(x.name && cmd(x.cmd), "Ошибка в checks");
    ensure(
      x.parallelGroup === undefined ||
        (typeof x.parallelGroup === "string" && x.parallelGroup.trim()),
      "Нужна непустая строка parallelGroup",
    );
    ensure(
      x.reuseOnIntegration === undefined ||
        typeof x.reuseOnIntegration === "boolean",
      "reuseOnIntegration должен быть true или false",
    );
  }
  for (const [prefix, list] of Object.entries({
    ...c.rules,
    ...c.allowedSources,
  })) {
    ensure(
      prefix && strings(list) && list.length,
      "Неправильный список для " + prefix,
    );
  }
  for (const rule of Object.values(c.rules).flat()) {
    ensure(
      rule.startsWith("docs/rules/") && fs.statSync(local(rule)).isFile(),
      "Нет " + rule,
    );
  }
  if (c.demo) {
    const url = new URL(c.demo.url);
    ensure(
      cmd(c.demo.cmd) &&
        url.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname),
      "Демо должно использовать локальный HTTP",
    );
  }
  return c;
}
export function plan(ids: string[]): Epic[] {
  ensure(
    ids.length && new Set(ids).size === ids.length,
    "Укажите неповторяющиеся ID эпиков",
  );
  return ids.map((id) => {
    ensure(/^E[0-9]+$/.test(id), "Ожидается E01, E02, …");
    const e: Epic = json(local("docs/epics/" + id + ".json"));
    ensure(
      e.id === id &&
        typeof e.goal === "string" &&
        e.goal.trim() &&
        strings(e.demo) &&
        e.demo.length &&
        Array.isArray(e.tasks) &&
        e.tasks.length,
      "Проверьте эпик " + id,
    );
    const seen = new Set<string>();
    for (const t of e.tasks) {
      ensure(
        /^T[0-9]+$/.test(t.id) &&
          !seen.has(t.id) &&
          typeof t.goal === "string" &&
          t.goal.trim() &&
          typeof t.acceptance === "string" &&
          t.acceptance.trim() &&
          strings(t.paths) &&
          t.paths.length,
        "Некорректная задача " + t.id,
      );
      for (const path of t.paths) {
        ensure(
          !path.startsWith("/") &&
            !path.includes("\\") &&
            !path.split("/").includes("..") &&
            path !== ".",
          "Нужны конкретные пути относительно проекта",
        );
        local(path);
      }
      seen.add(t.id);
    }
    return e;
  });
}
export function root() {
  const [top, common] = git(
    "rev-parse",
    "--show-toplevel",
    "--git-common-dir",
  ).split(/\r?\n/);
  ensure(
    common && relative(top, process.cwd()) === "",
    "Запустите в корне Git-проекта",
  );
  return common;
}
export function clean() {
  ensure(
    !git("status", "--porcelain", "--untracked-files=all"),
    "Сначала проверьте и зафиксируйте локальные изменения.",
  );
}
export function skill(name: string) {
  ensure(/^[a-z-]+$/.test(name), "Недопустимое имя навыка");
  return read(join(home, "skills", name, "SKILL.md"));
}
