import fs from "node:fs";
import { join, extname } from "node:path";
import { randomUUID } from "node:crypto";
import type { State, Config, Epic, Task } from "./types.js";
import { emptyUsage } from "./types.js";
import { Store } from "./store.js";
import {
  clean,
  ensure,
  git,
  head,
  current,
  checkTmp,
  read,
  local,
  scratch,
  pretty,
  skill,
} from "./project.js";
import { agent, capacity, execute, launch } from "./runner.js";
import { unchanged, publish, merge, remote, repo } from "./git.js";

export function begin(
  db: Store,
  config: Config,
  queue: Epic[],
  continuing = false,
) {
  clean();
  checkTmp();
  const [epic, ...rest] = queue;
  const branch = config.git.prefix + epic.id;
  for (const item of queue)
    ensure(!db.get("usage:" + item.id), "Повторный ID эпика. Выберите новый.");
  ensure(
    current() === config.git.base ||
      (continuing && config.git.mode === "local"),
    "Переключитесь на " + config.git.base,
  );
  const base = head();
  if (config.git.mode === "github")
    ensure(remote(config.git.base) === base, "Обновите локальную базу");
  git("switch", "-c", branch);
  const state: State = {
    project: process.cwd(),
    repository: config.git.mode === "github" ? repo() : undefined,
    config,
    queue: rest,
    epic,
    index: 0,
    phase: "work",
    branch,
    base,
    head: base,
    reviews: {},
    fixes: {},
    usage: emptyUsage(),
    attempt: 0,
    feedback: "",
    risky: false,
    handoff: "",
    notes: [],
    checks: [],
  };
  db.save(state);
  db.usage(state);
  return state;
}
const matches = (p: string, scope: string) =>
  p === scope || p.startsWith(scope.replace(/\/$/, "") + "/");
export function inspect(paths: string[], task: Task, c: Config) {
  ensure(paths.length, "Нет изменений в задаче " + task.id);
  for (const p of paths) {
    ensure(
      !/^(?:\.git(?:hub|ignore|modules|attributes)?|\.rcore|tmp|AGENTS\.md|docs\/(?:epics|rules|roadmap\.md))(?:\/|$)/i.test(
        p,
      ),
      "Защищённый путь " + p,
    );
    ensure(
      !/(^|\/)(?:\.env(?:\..*)?|id_rsa|.*\.(?:pem|pfx|key))$/i.test(p),
      "Проверьте конфиденциальный файл " + p,
    );
    ensure(
      task.paths.some((v) => matches(p, v)),
      "За рамками задачи " + p,
    );
    for (const [folder, extensions] of Object.entries(c.allowedSources)) {
      if (matches(p, folder))
        ensure(extensions.includes(extname(p)), "Недопустимый формат " + p);
    }
    local(p);
  }
  return (
    !!task.risk ||
    paths.some((p) =>
      /auth|payment|access|security|migrat|permission|contract|test|spec|workflow|schema|package\.json/i.test(
        p,
      ),
    )
  );
}
function changed() {
  return [
    ...new Set(
      ["diff", "ls-files"].flatMap((cmd) =>
        (cmd === "diff"
          ? git("diff", "--name-only", "--no-renames", "-z", "HEAD")
          : git("ls-files", "--others", "--exclude-standard", "-z")
        )
          .split("\0")
          .filter(Boolean),
      ),
    ),
  ];
}
export function report(data: any) {
  const valid = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0;
  ensure(
    data &&
      valid(data.passed) &&
      data.passed > 0 &&
      data.failed === 0 &&
      data.skipped === 0,
    "Нужны выполненные тесты, 0 упавших, 0 пропущенных",
  );
  return "passed=" + data.passed + " failed=0 skipped=0";
}
async function verify(s: State) {
  clean();
  checkTmp();
  s.checks = [];
  const root = scratch(s.epic.id + "/checks/" + randomUUID());
  for (const [i, x] of s.config.checks.entries()) {
    const dir = join(root, String(i));
    fs.mkdirSync(dir);
    const file = join(dir, "report.json");
    const start = Date.now();
    const code = await execute(x.cmd, dir, s.config.limits.timeoutSeconds, "", {
      RCORE_REPORT: file,
      RCORE_HEAD: s.head,
    });
    s.usage.seconds += (Date.now() - start) / 1000;
    unchanged(s);
    clean();
    try {
      ensure(code === 0, "exit " + code);
      const result = x.tests ? report(JSON.parse(read(local(file)))) : "OK";
      s.checks.push(x.name + " " + JSON.stringify(x.cmd) + " " + result);
    } catch (e) {
      return x.name + " " + String(e) + " | " + dir;
    }
  }
  return "";
}
function context(s: State, t: Task) {
  const rules = Object.entries(s.config.rules)
    .filter(([path]) =>
      t.paths.some((p) => matches(p, path) || matches(path, p)),
    )
    .flatMap(([, v]) => v);
  return pretty({
    epic: s.epic.goal,
    task: t,
    head: s.head,
    rules: [...new Set(rules)],
    checks: s.config.checks,
    handoff: s.handoff,
    feedback: s.feedback,
  });
}
export function reviewSlot(s: State, id: string) {
  const n = s.reviews[id] ?? 0;
  ensure(n < 2, "Требуется третье ревью " + id + ". Нужен владелец.");
  s.reviews[id] = n + 1;
}
function advance(s: State) {
  s.index++;
  s.risky = false;
  s.feedback = "";
  s.phase = s.index < s.epic.tasks.length ? "work" : "integrate";
}
function fix(s: State, id: string, reason: string) {
  s.feedback = reason;
  const n = s.fixes[id] ?? 0;
  ensure(
    n < 2 && s.reviews[id] !== 2,
    "Лимит исправлений или ревью " + id + ". " + reason,
  );
  s.fixes[id] = n + 1;
  s.phase = "work";
}
async function review(db: Store, s: State, t: Task | undefined) {
  const key = t?.id ?? s.epic.id;
  const from = t ? db.get("base:" + s.epic.id + ":" + t.id) : s.base;
  capacity(s);
  reviewSlot(s, key);
  const text = await agent(
    db,
    s,
    "review",
    pretty({ subject: t ?? s.epic, from, to: s.head, checks: s.checks }),
  );
  unchanged(s);
  clean();
  s.notes.push(key + " review " + s.reviews[key] + " " + text.slice(0, 1000));
  if (text.split(/\r?\n/)[0] === "APPROVE") {
    if (!t) s.phase = "summary";
    else if (t.large || s.reviews[key] > 1) s.phase = "reflect";
    else advance(s);
    return;
  }
  s.feedback = text;
  ensure(
    text.startsWith("CHANGES\n") || text.startsWith("CHANGES\r\n"),
    "Неверный формат ревью. " + text,
  );
  ensure(s.reviews[key] < 2, "Второе ревью требует изменений. " + text);
  if (!t) integrationFix(s, text);
  else s.phase = "work";
}
function integrationFix(s: State, feedback: string) {
  const all = s.epic.tasks;
  ensure(
    !all.some((t) => s.reviews[t.id] === 2),
    "Есть исчерпанные ревью. Владелец должен проверить пересечение.",
  );
  ensure(
    !all.some((t) => t.id === "integration"),
    "Повторная правка интеграции требует решения",
  );
  all.push({
    id: "integration",
    goal: "Исправить замечание к интеграции",
    acceptance: s.epic.goal,
    paths: [...new Set(all.flatMap((t) => t.paths))],
  });
  s.feedback = feedback;
  s.phase = "work";
}
export async function demo(s: State) {
  const cfg = s.config.demo;
  if (!cfg) return;
  async function ready() {
    try {
      return (
        await fetch(cfg!.url, {
          redirect: "error",
          signal: AbortSignal.timeout(1000),
        })
      ).ok;
    } catch {
      return false;
    }
  }
  ensure(
    !(await ready()),
    "URL уже занят. Остановите прежнее демо и повторите.",
  );
  const child = launch(
    cfg.cmd,
    scratch(s.epic.id + "/demo/" + randomUUID()),
    {},
    true,
  );
  let error: Error | undefined;
  child.on("error", (e) => (error = e));
  child.unref();
  for (let n = 0; n < 40; n++) {
    await new Promise((r) => setTimeout(r, 500));
    if (error) throw error;
    ensure(child.exitCode === null, "Демо завершилось раньше времени");
    if (await ready()) {
      s.demoPid = child.pid;
      return;
    }
  }
  child.kill();
  throw new Error("Демо не ответило за 20 секунд");
}
function show(s: State) {
  return {
    epic: s.epic.id,
    goal: s.epic.goal,
    version: s.head,
    base: s.base,
    branch: s.branch,
    pr: s.pr,
    url: s.config.demo?.url,
    pid: s.demoPid,
    demo: s.epic.demo,
    checks: s.checks,
    reviews: s.reviews,
    usage: s.usage,
    observations: s.notes.filter((n) => n.startsWith("reflect")),
    next: s.queue.map((x) => x.id),
  };
}
export async function drive(db: Store, s: State) {
  try {
    while (!db.get("pause")) {
      if (
        s.phase === "blocked" ||
        s.phase === "checkpoint" ||
        s.phase === "accepted"
      )
        break;
      const task = s.epic.tasks[s.index];
      if (s.phase !== "merging") unchanged(s);
      checkTmp();
      console.log(s.epic.id, task?.id ?? "-", s.phase);
      switch (s.phase) {
        case "work": {
          clean();
          const key = "base:" + s.epic.id + ":" + task.id;
          if (!db.get(key)) db.put(key, s.head);
          const msg = await agent(db, s, "work", context(s, task));
          unchanged(s);
          checkTmp();
          ensure(
            msg.split(/\r?\n/)[0] === "DONE",
            "Работа остановлена. " + msg,
          );
          const paths = changed();
          const risk = inspect(paths, task, s.config);
          s.risky ||= risk;
          git("--literal-pathspecs", "add", "--", ...paths);
          const staged = git(
            "diff",
            "--cached",
            "--name-only",
            "--no-renames",
            "-z",
          )
            .split("\0")
            .filter(Boolean);
          inspect(staged, task, s.config);
          git(
            "commit",
            "-m",
            s.epic.id + " " + task.id + " " + task.goal.slice(0, 110),
          );
          s.head = head();
          clean();
          s.handoff = msg.slice(0, 1800);
          fs.writeFileSync(
            local("tmp/" + s.lastRun + "/handoff.md"),
            s.handoff,
            { flag: "wx" },
          );
          s.notes.push(task.id + " " + s.handoff.slice(0, 480));
          s.phase = "verify";
          break;
        }
        case "verify": {
          const failed = await verify(s);
          if (failed) fix(s, task.id, failed);
          else if (s.risky) s.phase = "review";
          else if (task.large || s.fixes[task.id]) s.phase = "reflect";
          else advance(s);
          break;
        }
        case "review":
          await review(db, s, task);
          break;
        case "reflect":
        case "summary": {
          const summary = s.phase === "summary";
          const input = summary
            ? s.notes
            : s.notes.filter((n) => n.startsWith(task.id + " "));
          const note = await agent(
            db,
            s,
            "reflect",
            pretty({
              summary,
              observations: input,
              policy: skill("improve-harness"),
            }),
          );
          unchanged(s);
          clean();
          s.notes.push(
            "reflect " +
              (summary ? s.epic.id : task.id) +
              " " +
              note.slice(0, 1500),
          );
          if (summary) s.phase = "publish";
          else advance(s);
          break;
        }
        case "integrate": {
          const failure = await verify(s);
          if (failure) integrationFix(s, failure);
          else s.phase = "final-review";
          break;
        }
        case "final-review":
          await review(db, s, undefined);
          break;
        case "publish": {
          clean();
          if (s.config.git.mode === "github") publish(s);
          await demo(s);
          s.phase = "checkpoint";
          const report = pretty(show(s));
          fs.writeFileSync(
            join(scratch(s.epic.id), "checkpoint-" + randomUUID() + ".json"),
            report,
            { flag: "wx" },
          );
          console.log(report, "rcore accept " + s.head);
          break;
        }
        case "merging":
          if (s.config.git.mode === "github") merge(s);
          s.phase = "accepted";
          db.put("accepted:" + s.epic.id, pretty(show(s)));
          db.save(s, "accepted");
          db.usage(s);
          if (s.queue.length) s = begin(db, s.config, s.queue, true);
          break;
      }
      db.save(s);
      db.usage(s);
    }
  } catch (e) {
    s.previous = s.phase;
    s.phase = "blocked";
    s.reason = String(e);
    db.save(s, "blocked");
    db.usage(s);
    throw e;
  }
}
