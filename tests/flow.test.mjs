import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { resolve, join } from "node:path";
import { inspect, report } from "../dist/engine.js";
import { extractVerdict } from "../dist/runner.js";
import { DatabaseSync } from "node:sqlite";

const cli = resolve("dist/cli.js");
const tmp = resolve("tmp");
fs.mkdirSync(tmp, { recursive: true });
function project() {
  const cwd = fs.mkdtempSync(join(tmp, "test-"));
  const env = {
    ...process.env,
    GIT_CEILING_DIRECTORIES: tmp,
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  };
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "NODE_TEST_CONTEXT",
  ])
    delete env[key];
  const call = (cmd, args, fail = false) => {
    const r = spawnSync(cmd, args, {
      cwd,
      env,
      encoding: "utf8",
      timeout: 120000,
      windowsHide: true,
    });
    assert.equal(r.error, undefined);
    assert.equal(
      r.status === 0,
      !fail,
      JSON.stringify(args) + " " + r.stdout + r.stderr,
    );
    return r.stdout;
  };
  const run = (...a) => call(process.execPath, [cli, ...a]);
  const bad = (...a) => call(process.execPath, [cli, ...a], true);
  const git = (...a) => call("git", a).trim();
  const write = (p, v) =>
    fs.writeFileSync(
      join(cwd, p),
      typeof v === "string" ? v : JSON.stringify(v),
    );
  const read = (p) => fs.readFileSync(join(cwd, p), "utf8");
  const status = () => JSON.parse(run("status")).state;
  return { cwd, run, bad, git, write, read, status, env };
}
function ready(mode = "ok") {
  const p = project();
  p.run("init", "--node-reporter");
  const c = JSON.parse(p.read(".rcore/config.json"));
  c.runner = [process.execPath, "worker.mjs"];
  c.checks = [
    {
      name: "node",
      tests: true,
      cmd: [
        "node",
        "--test",
        "--test-reporter=./.rcore/node-reporter.mjs",
        "unit.test.mjs",
      ],
    },
  ];
  if (mode === "empty") c.checks[0].cmd = ["node", "-e", "process.exit(0)"];
  if (mode === "budget") c.limits.sessions = 1;
  p.write(".rcore/config.json", c);
  p.write(
    "unit.test.mjs",
    "import {test} from 'node:test';import assert from 'node:assert';import fs from 'node:fs';test('real',()=>assert.ok(fs.readFileSync('src/item.txt','utf8').length>0))",
  );
  p.write(
    "worker.mjs",
    `
    import fs from 'node:fs';
    const input=fs.readFileSync(0,'utf8');
    const role=process.env.RCORE_ROLE;
    const mode=${JSON.stringify(mode)};
    const events=fs.existsSync('tmp/events')?fs.readFileSync('tmp/events','utf8'):'';
    fs.appendFileSync('tmp/events',role+' '+process.pid+'\\n');
    let message='NONE';
    if(role==='work'){
      fs.mkdirSync('src',{recursive:true});
      if(input.includes('"id": "T02"')&&!input.includes('code-handoff'))process.exit(3);
      fs.appendFileSync('src/item.txt','yes\\n');
      message='DONE\\ncode-handoff';
    }else if(role==='review'){
      message=mode==='twice'||(mode==='once'&&!events.includes('review'))?'CHANGES\\nfix':'APPROVE';
    }
    console.log(JSON.stringify({message,usage:{input_tokens:50,output_tokens:8}}));
  `,
  );
  for (const id of ["E01", "E02"]) {
    p.write("docs/epics/" + id + ".json", {
      id,
      goal: "test",
      demo: ["read"],
      tasks: ["T01", "T02"].map((t) => ({
        id: t,
        goal: t,
        acceptance: "ok",
        paths: ["src/"],
        risk: mode === "once" || mode === "twice",
      })),
    });
  }
  p.git("config", "user.name", "Test");
  p.git("config", "user.email", "test@example.invalid");
  p.git("config", "commit.gpgsign", "false");
  p.git("add", "--all");
  p.git("commit", "-m", "baseline");
  return p;
}
test("init leaves language choices open and only adds the Node reporter on request", () => {
  const p = project();
  p.git("init", "-b", "main");
  p.write("Cargo.toml", "[workspace]\n");
  p.run("init");
  assert.deepEqual(fs.readdirSync(join(p.cwd, ".rcore")), ["config.json"]);
  const config = JSON.parse(p.read(".rcore/config.json"));
  assert.deepEqual(config.allowedSources, {});
  assert.deepEqual(config.checks, []);
  assert.doesNotThrow(() =>
    inspect(
      ["src/main.rs", "src/app.py", "src/Program.cs", "src/main.go"],
      { paths: ["src/"] },
      config,
    ),
  );
  assert.equal(p.read("Cargo.toml"), "[workspace]\n");
  for (const name of ["package.json", "tsconfig.json", "node_modules"])
    assert.ok(!fs.existsSync(join(p.cwd, name)));
  p.run("init", "--node-reporter");
  assert.ok(fs.existsSync(join(p.cwd, ".rcore/node-reporter.mjs")));
  p.write(".rcore/node-reporter.mjs", "keep");
  p.run("init");
  assert.equal(p.read(".rcore/node-reporter.mjs"), "keep");
});
test("dry-run and existing files", () => {
  const p = project();
  p.write("AGENTS.md", "keep");
  p.run("init", "--dry-run");
  assert.deepEqual(fs.readdirSync(p.cwd), ["AGENTS.md"]);
  p.run("init");
  p.run("init");
  assert.equal(p.read("AGENTS.md"), "keep");
  assert.match(p.read("docs/rcore.md"), /rcore watch start/);
  for (const name of ["workflow", "testing", "git", "frontend", "backend"])
    assert.ok(p.read("docs/rules/" + name + ".md").length > 100);
  p.write("docs/rules/backend.md", "custom");
  p.write(".rcore/config.json", { custom: true });
  p.run("init");
  assert.equal(p.read("docs/rules/backend.md"), "custom");
  assert.deepEqual(JSON.parse(p.read(".rcore/config.json")), { custom: true });
  assert.ok(fs.statSync(join(p.cwd, "tmp")).isDirectory());
  assert.equal(p.read(".gitignore"), "/tmp/\n");
  p.bad("doctor");
});
test("Orca prompt binds the exact workspace and CLI without writing agent files", () => {
  const p = project();
  const folder = join(p.cwd, "user's app");
  fs.mkdirSync(folder);
  const prompt = p.run("--cwd", folder, "prompt");
  assert.ok(prompt.includes(folder));
  assert.ok(prompt.includes(cli));
  assert.match(prompt, /rcore watch accept/);
  assert.doesNotMatch(prompt, /^name:/m);
  assert.deepEqual(fs.readdirSync(folder), []);
});
test("fresh sessions, handoff, real tests, pause, stale approval, idempotent accept and next epic", () => {
  const p = ready();
  p.run("doctor", "E01", "E02");
  p.run("watch", "start", "E01", "E02");
  const s = p.status();
  assert.equal(s.phase, "checkpoint");
  assert.equal(s.usage.sessions, 4);
  assert.match(s.checks[0], /passed=1/);
  const rows = p.read("tmp/events").trim().split("\n");
  assert.deepEqual(
    rows.map((x) => x.split(" ")[0]),
    ["work", "work", "review", "reflect"],
  );
  assert.notEqual(rows[0], rows[1]);
  assert.equal(s.usage.input, 200);
  p.bad("accept", "deadbeef");
  p.bad("precheck");
  p.run("pause");
  p.run("recover");
  assert.equal(p.status().phase, "checkpoint");
  p.run("resume");
  p.run("accept", s.head);
  const next = p.status();
  assert.equal(next.epic.id, "E02");
  assert.equal(next.phase, "checkpoint");
  p.bad("accept", s.head);
  p.run("accept", next.head);
  p.run("accept", next.head);
  assert.equal(p.status().phase, "accepted");
  p.run("export", "E01");
  assert.ok(p.read("docs/checkpoints/CP01.md").includes(s.head));
  p.bad("export", "E01");
  assert.equal(p.git("ls-files", "tmp"), "");
});
test("no third review after restarts", () => {
  const p = ready("twice");
  p.bad("start", "E01");
  const s = p.status();
  assert.equal(s.reviews.T01, 2);
  assert.equal(s.phase, "blocked");
  p.bad("retry", s.head);
  assert.equal(p.read("tmp/events").match(/review/g).length, 2);
});
test("parallel checks wait for siblings and only opted-in results carry over to the immediate integration", () => {
  const p = ready();
  const c = JSON.parse(p.read(".rcore/config.json"));
  p.write(
    "pair.mjs",
    `
    import fs from "node:fs";
    const [mine,peer]=process.argv.slice(2);
    const prefix="tmp/"+process.env.RCORE_HEAD;
    fs.writeFileSync(prefix+mine,"ready");
    for(let i=0;i<100&&!fs.existsSync(prefix+peer);i++)await new Promise(r=>setTimeout(r,50));
    if(!fs.existsSync(prefix+peer))process.exit(1);
    fs.appendFileSync("tmp/count-"+mine,"x");
  `,
  );
  c.checks.unshift(
    ...["a", "b"].map((item, i) => ({
      name: item,
      cmd: ["node", "pair.mjs", item, i ? "a" : "b"],
      parallelGroup: "fast",
      reuseOnIntegration: !i,
    })),
  );
  p.write(".rcore/config.json", c);
  p.git("add", "pair.mjs", ".rcore/config.json");
  p.git("commit", "-m", "enable parallel checks");
  p.run("start", "E01");
  const s = p.status();
  assert.equal(s.phase, "checkpoint");
  assert.equal(p.read("tmp/count-a"), "xx");
  assert.equal(p.read("tmp/count-b"), "xxx");
  assert.match(s.checks[0], /SHA/);
  assert.match(s.checks[2], /passed=1/);
});
test("a worker cannot switch branches, even with identical HEAD", () => {
  const p = ready();
  p.write(
    "worker.mjs",
    `import {execFileSync} from "node:child_process";
    execFileSync("git",["switch","-c","outside"]);
    console.log(JSON.stringify({message:"DONE"}))`,
  );
  p.git("add", "worker.mjs");
  p.git("commit", "-m", "branch change");
  p.bad("start", "E01");
  assert.equal(p.status().phase, "blocked");
  assert.match(p.status().reason, /HEAD/);
});
test("a dirty worktree cannot be accepted", () => {
  const p = ready();
  p.run("start", "E01");
  const { head } = p.status();
  p.write("untracked file.txt", "unexpected");
  p.bad("accept", head);
  assert.equal(p.status().phase, "checkpoint");
});
test("reflect follows accepted review only", () => {
  const p = ready("once");
  p.run("start", "E01");
  assert.deepEqual(
    p
      .read("tmp/events")
      .split("\n")
      .slice(0, 5)
      .map((x) => x.split(" ")[0]),
    ["work", "review", "work", "review", "reflect"],
  );
  assert.equal(p.status().phase, "checkpoint");
});
test("empty reports block after two fixes", () => {
  const p = ready("empty");
  p.bad("start", "E01");
  const s = p.status();
  assert.equal(s.phase, "blocked");
  assert.equal(s.fixes.T01, 2);
});
test("sessions are bounded", () => {
  const p = ready("budget");
  p.bad("start", "E01");
  assert.equal(p.status().usage.sessions, 1);
});
test("invalid tests and disallowed paths", () => {
  for (const r of [
    { passed: 0, failed: 0, skipped: 0 },
    { passed: 1, failed: 0, skipped: 1 },
    { passed: 2, failed: 1, skipped: 0 },
    {},
  ])
    assert.throws(() => report(r));
  const c = { allowedSources: { src: [".ts"] } };
  for (const f of [
    "src/evil.py",
    "tmp/file",
    "../other",
    ".rcore/config.json",
    "src/.env",
    "other",
  ]) {
    assert.throws(() =>
      inspect([f], { paths: ["src/", "tmp/", ".rcore/"] }, c),
    );
  }
});
test("interrupted attempt blocks duplicate dispatch", () => {
  const p = ready("budget");
  p.bad("start", "E01");
  const db = new DatabaseSync(join(p.cwd, ".git/rcore/state.sqlite"));
  const s = JSON.parse(
    db.prepare("select v from meta where k='state'").get().v,
  );
  s.phase = "work";
  s.config.limits.sessions = 20;
  db.prepare("update meta set v=? where k='state'").run(JSON.stringify(s));
  db.exec("update meta set v='unknown' where k='inflight'");
  db.close();
  p.run("precheck");
  p.bad("recover");
  assert.equal(p.status().phase, "blocked");
  p.bad("precheck");
  assert.equal(p.read("tmp/events").trim().split("\n").length, 1);
});

test("extractVerdict strips prepended progress lines for all roles without masking missing markers", () => {
  const longChatter = "Waiting for cargo test...\n".repeat(400);
  assert.equal(
    extractVerdict(longChatter + "DONE\n- summary", "work"),
    "DONE\n- summary",
  );
  assert.equal(
    extractVerdict("Running checks...\nBLOCKED\nMissing fixture", "work"),
    "BLOCKED\nMissing fixture",
  );
  assert.equal(
    extractVerdict("Inspecting diff...\nAPPROVE", "review"),
    "APPROVE",
  );
  assert.equal(
    extractVerdict("Inspecting diff...\nCHANGES\nFix null check", "review"),
    "CHANGES\nFix null check",
  );
  assert.equal(extractVerdict("Thinking...\nNONE", "reflect"), "NONE");
  // Well-formed responses starting with a marker stay intact
  assert.equal(
    extractVerdict("DONE\nfirst\nDONE\nsecond", "work"),
    "DONE\nfirst\nDONE\nsecond",
  );
  // Missing standalone marker is NOT silently rewritten
  assert.equal(
    extractVerdict("The task is DONE in prose", "work"),
    "The task is DONE in prose",
  );
  assert.equal(
    extractVerdict("Error: runner crashed", "work"),
    "Error: runner crashed",
  );
});

test("runner with prepended progress chatter before DONE and APPROVE reaches checkpoint", () => {
  const p = ready();
  p.write(
    "worker.mjs",
    `
    import fs from 'node:fs';
    const role=process.env.RCORE_ROLE;
    const chatter='Waiting for cargo test...\\n'.repeat(300);
    if(role==='work'){
      fs.mkdirSync('src',{recursive:true});
      fs.appendFileSync('src/item.txt','ok\\n');
      console.log(JSON.stringify({message:chatter+'DONE\\nclean-handoff',usage:{input_tokens:10,output_tokens:5}}));
    }else if(role==='review'){
      console.log(JSON.stringify({message:'Checking diff...\\nAPPROVE',usage:{input_tokens:10,output_tokens:5}}));
    }else{
      console.log(JSON.stringify({message:'Summarizing...\\nNONE',usage:{input_tokens:10,output_tokens:5}}));
    }
  `,
  );
  p.git("add", "worker.mjs");
  p.git("commit", "-m", "worker with progress chatter");
  p.run("start", "E01");
  const s = p.status();
  assert.equal(s.phase, "checkpoint");
  assert.equal(s.handoff, "DONE\nclean-handoff");
});
