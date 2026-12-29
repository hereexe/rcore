import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { resolve, join } from "node:path";

const cli = resolve("dist/cli.js");
const tmp = resolve("tmp");
fs.mkdirSync(tmp, { recursive: true });

function sandbox() {
  const root = fs.mkdtempSync(join(tmp, "hub-test-"));
  const hubDir = join(root, "hub-data");
  const botsDir = join(root, "orca-bots");
  const appDir = join(root, "My Demo App");
  fs.mkdirSync(appDir, { recursive: true });

  const env = {
    ...process.env,
    RCORE_HUB_DIR: hubDir,
    RCORE_ORCA_BOTS_DIR: botsDir,
    GIT_CEILING_DIRECTORIES: root,
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  };
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "NODE_TEST_CONTEXT",
  ]) {
    delete env[key];
  }

  const run = (cwd, args, fail = false) => {
    const r = spawnSync(process.execPath, [cli, ...args], {
      cwd,
      env,
      encoding: "utf8",
      timeout: 60000,
      windowsHide: true,
    });
    assert.equal(r.error, undefined);
    assert.equal(
      r.status === 0,
      !fail,
      JSON.stringify(args) + " exit=" + r.status + " " + r.stdout + r.stderr,
    );
    return r;
  };

  return { root, hubDir, botsDir, appDir, run };
}

test("rcore init auto-registers project in hub and hub status/precheck/prompt work", () => {
  const s = sandbox();
  const initOut = s.run(s.appDir, ["init"]).stdout;
  assert.match(initOut, /зарегистрирован как "my-demo-app"/);

  const list = JSON.parse(s.run(s.appDir, ["hub", "list"]).stdout);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, "my-demo-app");

  const status = JSON.parse(s.run(s.appDir, ["hub", "status"]).stdout);
  assert.deepEqual(status, [{ id: "my-demo-app", phase: "idle" }]);

  // precheck returns exit code 1 when there are no new events
  const pre = s.run(s.appDir, ["hub", "precheck"], true);
  assert.equal(pre.status, 1);

  const prompt = s.run(s.appDir, ["hub", "prompt", "group"]).stdout;
  assert.ok(prompt.includes(cli));
  assert.match(prompt, /hub/);
  assert.match(prompt, /Ты только диспетчер/);

  // remove works cleanly
  s.run(s.appDir, ["hub", "remove", "my-demo-app"]);
  assert.deepEqual(JSON.parse(s.run(s.appDir, ["hub", "list"]).stdout), []);
});

test("rcore init --no-hub skips hub registration and --id overrides ID", () => {
  const s = sandbox();
  s.run(s.appDir, ["init", "--no-hub"]);
  assert.deepEqual(JSON.parse(s.run(s.appDir, ["hub", "list"]).stdout), []);

  s.run(s.appDir, ["init", "--id", "custom-app"]);
  const list = JSON.parse(s.run(s.appDir, ["hub", "list"]).stdout);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, "custom-app");
});

test("rcore bots syncs SOUL.md for rcore-hub and project bot when folders exist, or prints checklist when missing", () => {
  const s = sandbox();
  fs.mkdirSync(join(s.botsDir, "rcore-hub"), { recursive: true });

  s.run(s.appDir, ["init", "--id", "shop"]);
  const hubSoul1 = fs.readFileSync(
    join(s.botsDir, "rcore-hub", "SOUL.md"),
    "utf8",
  );
  assert.match(hubSoul1, /shop → rcore-shop/);

  // Bot folder does not exist yet -> prints concise checklist
  const outMissing = s.run(s.appDir, ["bots"]).stdout;
  assert.match(outMissing, /Бот rcore-shop ещё не создан в Orca/);
  assert.match(outMissing, /Имя: rcore-shop/);

  // Once Orca creates the bot folder, `rcore bots` writes its SOUL.md automatically
  fs.mkdirSync(join(s.botsDir, "rcore-shop"), { recursive: true });
  const outSynced = s.run(s.appDir, ["bots"]).stdout;
  assert.match(outSynced, /rcore-shop: SOUL\.md синхронизирован автоматически/);

  const botSoul = fs.readFileSync(
    join(s.botsDir, "rcore-shop", "SOUL.md"),
    "utf8",
  );
  assert.match(botSoul, /# rcore-shop/);
  assert.ok(botSoul.includes(fs.realpathSync(s.appDir)));
  assert.match(botSoul, /Твой единственный проект — shop/);

  const status = JSON.parse(s.run(s.appDir, ["bots", "status"]).stdout);
  assert.equal(status.hubBotExists, true);
  assert.equal(status.projects[0].exists, true);
});
