import { command, git, ensure, current, clean, local } from "./project.js";
import type { State } from "./types.js";
const gh = (...args: string[]) => command("gh", ...args);
const api = (...args: string[]) => JSON.parse(gh("api", ...args));
// One consistent branch, commit and worktree snapshot per external boundary.
// Never reuse it across worker, test or Git operations.
export function snapshot(
  expected?: Pick<State, "head" | "branch">,
  allowChanges = false,
) {
  local("tmp");
  const rows = git(
    "status",
    "--porcelain=v2",
    "--branch",
    "--no-ahead-behind",
    "--no-renames",
    "--untracked-files=all",
    "-z",
  )
    .split("\0")
    .filter(Boolean);
  const head = rows
    .find((x) => x.startsWith("# branch.oid "))
    ?.slice("# branch.oid ".length);
  const branch = rows
    .find((x) => x.startsWith("# branch.head "))
    ?.slice("# branch.head ".length);
  ensure(
    head && branch && head !== "(initial)" && branch !== "(detached)",
    "Нужны ветка и первый коммит.",
  );
  if (expected)
    ensure(
      head === expected.head && branch === expected.branch,
      "Ветка или HEAD изменились вне rcore",
    );
  const paths: string[] = [];
  for (const row of rows) {
    if (row.startsWith("# ")) continue;
    ensure(
      allowChanges,
      "Сначала проверьте и зафиксируйте локальные изменения.",
    );
    if (row.startsWith("? ")) paths.push(row.slice(2));
    else {
      // Format 1 has eight space-delimited fields before the raw pathname.
      const path = /^1 (?:[^ ]+ ){7}([\s\S]+)$/.exec(row)?.[1];
      ensure(
        path,
        "Конфликт или неизвестный статус Git. Проверьте git status.",
      );
      paths.push(path);
    }
  }
  return { head, branch, paths: [...new Set(paths)] };
}
export function remote(base: string) {
  const sha = git(
    "ls-remote",
    "--exit-code",
    "origin",
    "refs/heads/" + base,
  ).split(/\s/)[0];
  ensure(sha, "Нет ветки origin/" + base);
  return sha;
}
export function repo() {
  const url = git("remote", "get-url", "origin");
  const match = url.match(
    /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/,
  );
  ensure(match, "Нужен GitHub origin (HTTPS или SSH)");
  ensure(
    url === git("remote", "get-url", "--push", "origin"),
    "Адрес push отличается от origin",
  );
  return match[1];
}
export function publish(s: State) {
  const name = repo(),
    base = s.config.git.base;
  ensure(name === s.repository, "origin изменился");
  ensure(remote(base) === s.base, "База изменилась. Требуется сверка.");
  git("push", "origin", "HEAD:refs/heads/" + s.branch);
  const find = () =>
    JSON.parse(
      gh(
        "pr",
        "list",
        "-R",
        name,
        "--head",
        s.branch,
        "--base",
        base,
        "--json",
        "number,headRefOid",
      ),
    );
  let rows = find();
  if (!rows.length) {
    gh(
      "pr",
      "create",
      "-R",
      name,
      "--head",
      s.branch,
      "--base",
      base,
      "--title",
      s.epic.id + " " + s.epic.goal.slice(0, 120),
      "--body",
      [
        s.epic.goal,
        "",
        "## Проверить",
        ...s.epic.demo.map((x) => "- " + x),
        "",
        "## Локальные проверки",
        ...s.config.checks.map((x) => "- " + x.name),
        "Проверено локально на " + s.head + " перед первым открытием PR.",
      ].join("\n"),
    );
    rows = find();
  }
  ensure(
    rows.length === 1 && rows[0].headRefOid === s.head,
    "Не найден однозначный PR",
  );
  ensure(!s.pr || s.pr === rows[0].number, "PR был заменён");
  s.pr = rows[0].number;
}
export function merge(s: State) {
  clean();
  const name = repo(),
    base = s.config.git.base;
  ensure(name === s.repository, "origin изменился");
  const info = api("repos/" + name + "/pulls/" + s.pr);
  ensure(
    info.head.sha === s.approved &&
      s.head === s.approved &&
      info.head.ref === s.branch &&
      info.head.repo.full_name === name &&
      info.base.ref === base,
    "Версия PR изменилась. Слияние заблокировано.",
  );
  if (!info.merged) {
    snapshot(s);
    ensure(
      info.state === "open" &&
        !info.draft &&
        remote(base) === s.base &&
        info.base.sha === s.base,
      "Проверьте PR и базу",
    );
    const policy = api(
      "repos/" +
        name +
        "/branches/" +
        encodeURIComponent(base) +
        "/protection/required_status_checks",
    );
    ensure(
      policy.strict === true && policy.contexts?.length,
      "Нужны строгие обязательные проверки защищённой базы",
    );
    const rows = JSON.parse(
      gh(
        "pr",
        "checks",
        String(s.pr),
        "-R",
        name,
        "--required",
        "--json",
        "name,state",
      ),
    );
    ensure(
      policy.contexts.every((n: string) =>
        rows.some((r: any) => r.name === n),
      ) && rows.every((r: any) => r.state === "SUCCESS"),
      "Не все обязательные проверки успешны",
    );
    gh(
      "pr",
      "merge",
      String(s.pr),
      "-R",
      name,
      "--squash",
      "--match-head-commit",
      s.head,
    );
  }
  const done = api("repos/" + name + "/pulls/" + s.pr);
  ensure(
    done.merged && done.head.sha === s.head,
    "Слияние пока не подтверждено",
  );
  git("fetch", "origin", "refs/heads/" + base);
  git("merge-base", "--is-ancestor", done.merge_commit_sha, "FETCH_HEAD");
  git("merge-base", "--is-ancestor", base, "FETCH_HEAD");
  if (current() !== base) {
    snapshot(s);
    git("switch", base);
  }
  git("merge", "--ff-only", "FETCH_HEAD");
}
