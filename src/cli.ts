#!/usr/bin/env node
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import {
  config,
  root,
  plan,
  skill,
  init,
  pretty,
  ensure,
  checkTmp,
  current,
  local,
  home,
} from "./project.js";
import { Store, alive } from "./store.js";
import { begin, drive, demo } from "./engine.js";
import { snapshot } from "./git.js";
import { registerProject, runHub } from "./hub.js";
import { buildProjectPrompt, runBots, syncOrcaBots } from "./bots.js";
import { join, relative, isAbsolute } from "node:path";

const argv = process.argv.slice(2);
if (argv[0] === "--cwd") {
  process.chdir(argv[1]);
  argv.splice(0, 2);
}
const [verb, ...args] = argv;
const help = `rcore · Checkpoint CLI
  init [--dry-run] [--idea FILE] [--node-reporter] [--id ID] [--no-hub]   подготовить проект и подключить к hub
  bots [ID | sync | status]        настроить или синхронизировать ботов Orca
  hub <add|remove|list|status|precheck|seen|prompt>   монитор всех проектов
  prompt                           промпт Orca с путём к текущему проекту
  skill NAME                       start | work | handoff | review | reflect | improve-harness | orca
  doctor [E01 ...]                 проверить конфигурацию и карту
  start E01 [E02 ...]              запустить согласованный план
  status | history                 состояние, расход или журнал
  export E01                       записать принятый checkpoint в docs/checkpoints/
  precheck                         код 0 только при необходимости восстановления
  close SHA                        закрыть заблокированный план вручную, сохранив ветку
  pause | resume                   остановка между шагами, продолжение
  watch [start E01 | accept SHA]   надзор до границы эпика
  retry SHA                        ручное продолжение после сверки
  demo                             заново открыть демо на checkpoint
  changes SHA "замечание"          вернуть эпик в работу
  accept SHA                       принять и продолжить план
`;

async function watch() {
  let failures: number[] = [];
  ensure(
    !args.length || ["start", "accept", "resume", "changes"].includes(args[0]),
    "watch [start|accept|changes|resume]",
  );
  let action = args.length ? args : ["recover"];
  for (;;) {
    const code = await new Promise((resolve) => {
      const proc = spawn(process.execPath, [process.argv[1], ...action], {
        stdio: "inherit",
        windowsHide: true,
      });
      proc.on("exit", resolve);
    });
    if (code === 0) return;
    if (code === 2) {
      process.exitCode = 2;
      return;
    }
    action = ["recover"];
    const now = Date.now();
    failures = failures.filter((t) => now - t < 600000);
    failures.push(now);
    ensure(failures.length <= 3, "Слишком много перезапусков. Нужен владелец.");
    await new Promise((r) => setTimeout(r, 2000 * failures.length));
  }
}
async function main() {
  if (!verb || ["help", "--help", "-h"].includes(verb)) {
    console.log(help);
    return;
  }
  if (verb === "skill") {
    console.log(skill(args[0] ?? "start"));
    return;
  }
  if (verb === "hub") {
    runHub(args);
    return;
  }
  if (verb === "bots") {
    runBots(args);
    return;
  }
  if (verb === "prompt") {
    console.log(buildProjectPrompt(process.cwd()));
    return;
  }
  if (verb === "init") {
    const i = args.indexOf("--idea");
    ensure(
      i === -1 || (args[i + 1] && !args[i + 1].startsWith("--")),
      "Укажите файл идеи",
    );
    const idIdx = args.indexOf("--id");
    ensure(
      idIdx === -1 || (args[idIdx + 1] && !args[idIdx + 1].startsWith("--")),
      "Укажите короткий ID проекта",
    );
    ensure(
      args.every(
        (v, n) =>
          v === "--dry-run" ||
          v === "--node-reporter" ||
          v === "--no-hub" ||
          v === "--idea" ||
          v === "--id" ||
          (i >= 0 && n === i + 1) ||
          (idIdx >= 0 && n === idIdx + 1),
      ),
      "Проверьте параметры init",
    );
    const dry = args.includes("--dry-run");
    init(
      dry,
      i < 0 ? undefined : args[i + 1],
      args.includes("--node-reporter"),
    );
    if (!dry && !args.includes("--no-hub")) {
      const relTmp = relative(join(home, "tmp"), process.cwd());
      const insideOwnTmp =
        !relTmp.startsWith("..") && !isAbsolute(relTmp) && relTmp !== "";
      if (!insideOwnTmp || process.env.RCORE_HUB_DIR) {
        const reg = registerProject(
          process.cwd(),
          idIdx < 0 ? undefined : args[idIdx + 1],
          false,
        );
        const synced = syncOrcaBots(reg.id);
        console.log(
          reg.added
            ? `Hub: проект зарегистрирован как "${reg.id}".`
            : `Hub: проект уже зарегистрирован как "${reg.id}".`,
        );
        if (synced.hubUpdated || synced.botsUpdated.length) {
          console.log(
            `Orca: SOUL.md обновлён (${[
              synced.hubUpdated ? "rcore-hub" : "",
              ...synced.botsUpdated,
            ]
              .filter(Boolean)
              .join(", ")}).`,
          );
        }
        if (synced.botsMissing.length) {
          console.log(
            `Orca: для настройки бота ${synced.botsMissing[0]} выполните: rcore bots`,
          );
        }
      }
    }
    return;
  }
  if (verb === "watch") return watch();
  const commonDir = root();
  if (verb === "doctor") {
    checkTmp();
    const c = config();
    const epics = plan(args.length ? args : ["E01"]);
    console.log(
      pretty({
        config: c,
        current: current(),
        epics: epics.map((e) => e.id),
        node: process.version,
        readyToInspect: true,
      }),
    );
    return;
  }
  const db = new Store(commonDir);
  if (verb === "export") {
    const id = args[0];
    ensure(/^E[0-9]+$/.test(id), "Укажите ID эпика");
    const saved = db.get("accepted:" + id);
    ensure(saved, "Нет принятого результата для " + id);
    const item = JSON.parse(saved);
    const file = "docs/checkpoints/CP" + id.slice(1) + ".md";
    mkdirSync(local("docs/checkpoints"), { recursive: true });
    const lines = [
      "# " + id + " · принято",
      "",
      item.goal,
      "",
      "Git " + item.version,
      item.pr ? "PR #" + item.pr : "Локальный режим",
      "",
      "## Проверено",
      "",
      ...item.demo.map((x: string) => "- " + x),
      "",
      "## Автоматические проверки",
      "",
      ...item.checks.map((x: string) => "- " + x),
      "",
      "Сессии " + item.usage.sessions,
      "",
    ];
    writeFileSync(local(file), lines.join("\n"), { flag: "wx" });
    console.log(file);
    db.db.close();
    return;
  }
  if (verb === "precheck") {
    const state = db.state(),
      pid = Number(db.get("lock"));
    if (
      !state ||
      db.get("pause") ||
      (pid && alive(pid)) ||
      ["blocked", "checkpoint"].includes(state.phase) ||
      (state.phase === "accepted" && !state.queue.length)
    )
      process.exitCode = 1;
    db.db.close();
    return;
  }
  if (verb === "status") {
    const state = db.state();
    console.log(
      pretty({
        paused: !!db.get("pause"),
        phase: state?.phase ?? "idle",
        state,
        usage: db.reports(),
      }),
    );
    return;
  }
  if (verb === "history") {
    console.log(
      pretty(
        db.db.prepare("SELECT * FROM events ORDER BY seq DESC LIMIT 50").all(),
      ),
    );
    return;
  }
  if (verb === "pause") {
    db.put("pause", "1");
    console.log("Пауза перед следующим шагом");
    return;
  }
  db.acquire();
  try {
    let s = db.state();
    if (verb === "start") {
      ensure(
        !s || (s.phase === "accepted" && !s.queue.length),
        "План уже существует. Проверьте status",
      );
      ensure(!db.get("pause"), "Сначала снимите паузу");
      s = begin(db, config(), plan(args));
    } else {
      if (verb === "resume") db.put("pause", "");
      if (!s && ["resume", "recover"].includes(verb)) return;
      ensure(s, "Нет активного плана");
      if (verb === "close") {
        ensure(
          s.phase === "blocked" && args[0] === s.head,
          "Нужна блокировка и актуальный SHA",
        );
        db.put("closed:" + s.epic.id, JSON.stringify(s));
        db.put("state", "");
        db.put("inflight", "");
        console.log(
          "План закрыт без слияния. Проверьте ветку, процессы и PR вручную.",
        );
        return;
      }
      if (db.get("pause")) {
        console.log("Пауза");
        return;
      }
      if (verb === "accept" && s.phase === "accepted" && s.approved === args[0])
        return;
      if (verb === "accept" || verb === "changes" || verb === "demo") {
        ensure(s.phase === "checkpoint", "Нет открытого checkpoint");
        snapshot(s);
        if (verb === "demo") {
          await demo(s);
          db.save(s);
          console.log(s.config.demo?.url ?? s.epic.demo);
          return;
        }
        ensure(s.head === args[0], "Нужен полный SHA показанного checkpoint");
        if (verb === "accept") {
          s.approved = s.head;
          s.phase = "merging";
        } else {
          const text = args.slice(1).join(" ").trim();
          ensure(text, "Укажите замечание");
          ensure(
            (s.reviews[s.epic.id] ?? 0) < 2,
            "Лимит ревью эпика исчерпан. Нужен ручной разбор.",
          );
          const paths = [...new Set(s.epic.tasks.flatMap((t) => t.paths))];
          s.epic.tasks.push({
            id: "feedback-" + s.epic.tasks.length,
            goal: text,
            acceptance: text,
            paths,
          });
          s.feedback = text;
          s.phase = "work";
        }
        db.save(s, verb);
      } else if (verb === "retry") {
        ensure(
          s.phase === "blocked" && s.previous && s.head === args[0],
          "Нужна блокировка и актуальный SHA",
        );
        ensure(
          !["review", "final-review"].includes(s.previous) ||
            (s.reviews[s.epic.tasks[s.index]?.id ?? s.epic.id] ?? 0) < 2,
          "Третье ревью запрещено",
        );
        ensure(
          !(s.previous === "verify" && s.fixes[s.epic.tasks[s.index]?.id] >= 2),
          "Лимит исправлений",
        );
        snapshot(s);
        s.phase = s.previous;
        s.previous = undefined;
        s.reason = undefined;
        db.save(s, "manual retry");
      } else if (!["resume", "recover"].includes(verb)) throw new Error(help);
      else if (s.phase === "accepted" && s.queue.length)
        s = begin(db, s.config, s.queue, true);
      else if (s.phase === "blocked") {
        console.error(s.reason);
        process.exitCode = 2;
        return;
      } else if (s.phase === "checkpoint" || s.phase === "accepted") {
        console.log(s.phase, s.head);
        return;
      } else if (db.get("inflight")) {
        s.previous = s.phase;
        s.phase = "blocked";
        s.reason =
          "Прерванный процесс. Сверьте активные сессии, PR, HEAD и файлы перед retry.";
        db.save(s);
        throw new Error(s.reason);
      }
    }
    await drive(db, s);
    const end = db.state();
    console.log(end?.phase, end?.head);
  } finally {
    db.put("lock", "");
    db.db.close();
  }
}
main().catch((e) => {
  console.error(e.message ?? String(e));
  process.exitCode = 2;
});
