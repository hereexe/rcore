import { spawn } from "node:child_process";
import fs from "node:fs";
import { join, dirname, delimiter, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";
import type { Cmd, State } from "./types.js";
import type { Store } from "./store.js";
import { ensure, local, read, scratch, skill } from "./project.js";

function windowsBin(args: Cmd) {
  if (process.platform !== "win32") return args;
  const [bin, ...rest] = args;
  if (bin === "npm")
    return [
      process.execPath,
      join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"),
      ...rest,
    ];
  if (bin === "codex") {
    for (const dir of (process.env.PATH ?? "")
      .split(delimiter)
      .filter(isAbsolute)) {
      if (fs.existsSync(join(dir, "codex.exe")))
        return [join(dir, "codex.exe"), ...rest];
      const file = join(dir, "node_modules/@openai/codex/bin/codex.js");
      if (fs.existsSync(file)) return [process.execPath, file, ...rest];
    }
  }
  return args;
}
export function env(dir: string) {
  return { ...process.env, TMP: dir, TEMP: dir, TMPDIR: dir, RCORE_TMP: dir };
}
export function launch(
  args: Cmd,
  dir: string,
  more: Record<string, string> = {},
  background = false,
) {
  const [file, ...rest] = windowsBin(args);
  const out = fs.openSync(join(dir, "stdout.log"), "wx");
  const err = fs.openSync(join(dir, "stderr.log"), "wx");
  try {
    return spawn(file, rest, {
      windowsHide: true,
      env: { ...env(dir), ...more },
      detached: background,
      stdio: [background ? "ignore" : "pipe", out, err],
    });
  } finally {
    fs.closeSync(out);
    fs.closeSync(err);
  }
}
export async function execute(
  cmd: Cmd,
  dir: string,
  timeout: number,
  input = "",
  more: Record<string, string> = {},
) {
  const child = launch(cmd, dir, more);
  child.stdin?.on("error", () => {});
  child.stdin?.end(input);
  return new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(
        new Error(
          "Таймаут. Проверьте дочерние процессы перед восстановлением.",
        ),
      );
    }, timeout * 1000);
    child.once("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve(code ?? -1);
    });
  });
}
function measure(s: State, event: any) {
  const u = s.usage;
  const n = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0;
  if (n(event?.input_tokens) && n(event?.output_tokens)) {
    u.input += event.input_tokens;
    u.output += event.output_tokens;
    u.measured++;
    if (n(event.cached_input_tokens)) u.cached += event.cached_input_tokens;
  }
  if (n(event?.peak_context))
    u.peak = Math.max(u.peak ?? 0, event.peak_context);
  if (n(event?.cost_usd)) {
    u.costUSD = (u.costUSD ?? 0) + event.cost_usd;
    u.priced++;
  }
}
export function capacity(s: State) {
  const u = s.usage,
    l = s.config.limits;
  const ratio = Math.max(
    u.sessions / l.sessions,
    (u.input + u.output) / l.tokens,
    u.seconds / (60 * l.minutes),
  );
  if (ratio >= 0.8) console.error("Использовано ≥80% одного из лимитов эпика.");
  ensure(ratio < 1, "Лимит эпика исчерпан. Проверьте rcore status.");
}
const ROLE_MARKERS: Record<"work" | "review" | "reflect", readonly string[]> = {
  work: ["DONE", "BLOCKED"],
  review: ["APPROVE", "CHANGES"],
  reflect: ["NONE"],
};

export function extractVerdict(
  text: string,
  role: "work" | "review" | "reflect",
): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  const markers = ROLE_MARKERS[role];
  const lines = trimmed.split(/\r?\n/);
  const first = lines[0].trim();
  if (markers.includes(first)) {
    return [first, ...lines.slice(1)].join("\n").trim();
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    const candidate = lines[i].trim();
    if (markers.includes(candidate)) {
      return [candidate, ...lines.slice(i + 1)].join("\n").trim();
    }
  }
  return trimmed;
}

export async function agent(
  db: Store,
  s: State,
  role: "work" | "review" | "reflect",
  prompt: string,
) {
  capacity(s);
  const key =
    s.epic.id +
    "/" +
    (s.epic.tasks[s.index]?.id ?? "epic") +
    "/" +
    role +
    "-" +
    randomUUID();
  const dir = scratch(key);
  s.lastRun = key;
  s.attempt++;
  s.usage.sessions++;
  db.save(s, "start " + key);
  const codex = s.config.runner === "codex";
  const cmd = codex
    ? [
        "codex",
        "exec",
        "--ephemeral",
        "--json",
        "--sandbox",
        role === "work" ? "workspace-write" : "read-only",
        "--output-last-message",
        join(dir, "result.txt"),
        "-",
      ]
    : (s.config.runner as Cmd);
  const text =
    skill(role) +
    (role === "work" ? "\n" + skill("handoff") : "") +
    "\n\nRCORE_TMP=" +
    dir +
    "\n" +
    prompt;
  const start = Date.now();
  console.log(s.epic.id, role, key);
  const code = await execute(cmd, dir, s.config.limits.timeoutSeconds, text, {
    RCORE_ROLE: role,
  });
  s.usage.seconds += (Date.now() - start) / 1000;
  const raw = read(local(join(dir, "stdout.log")));
  let result = "";
  if (codex) {
    for (const line of raw.split("\n")) {
      try {
        const item = JSON.parse(line);
        if (item.type === "turn.completed") measure(s, item.usage);
      } catch {}
    }
    if (!code) result = read(local(join(dir, "result.txt"))).trim();
  } else if (!code) {
    const data = JSON.parse(raw);
    measure(s, data.usage);
    if (typeof data.message === "string") result = data.message.trim();
  }
  db.usage(s);
  ensure(
    code === 0 && result,
    "Исполнитель не вернул результат. Проверьте tmp/" + key,
  );
  return extractVerdict(result, role).slice(0, 6000);
}
