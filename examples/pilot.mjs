import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { resolve, join } from "node:path";

const root = resolve(import.meta.dirname, "..");
const tmp = join(root, "tmp");
fs.mkdirSync(tmp, { recursive: true });
const cwd = fs.mkdtempSync(join(tmp, "pilot-"));
const run = (bin, ...args) =>
  execFileSync(bin, args, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, GIT_CEILING_DIRECTORIES: tmp },
  });
const cli = (...args) =>
  run(process.execPath, join(root, "dist/cli.js"), ...args);
const write = (name, body) =>
  fs.writeFileSync(
    join(cwd, name),
    typeof body === "string" ? body : JSON.stringify(body, null, 2),
  );
console.log("Пилот без модели и сети. Тестовый проект:", cwd);
cli("init", "--node-reporter");
run("git", "config", "user.name", "Local Pilot");
run("git", "config", "user.email", "pilot@example.invalid");
run("git", "config", "commit.gpgsign", "false");
const c = JSON.parse(fs.readFileSync(join(cwd, ".rcore/config.json"), "utf8"));
c.runner = ["node", "worker.mjs"];
c.checks = [
  {
    name: "unit",
    tests: true,
    cmd: [
      "node",
      "--test",
      "--test-reporter=./.rcore/node-reporter.mjs",
      "unit.test.mjs",
    ],
  },
];
write(".rcore/config.json", c);
write("docs/epics/E01.json", {
  id: "E01",
  goal: "Проверить передачу между двумя процессами",
  demo: [
    "Выполни node result.mjs. Должно появиться сообщение OK и два разных PID.",
  ],
  tasks: [
    {
      id: "T01",
      goal: "Создать значение",
      paths: ["first.json"],
      acceptance: "Сохранён UUID",
    },
    {
      id: "T02",
      goal: "Передать значение",
      paths: ["second.json"],
      acceptance: "Второй процесс получил UUID из handoff",
    },
  ],
});
write(
  "worker.mjs",
  `
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
const input=fs.readFileSync(0,'utf8');
const role=process.env.RCORE_ROLE;
let message='NONE';
if(role==='work'){
  const first=input.includes('"id": "T01"');
  const uuid=first?randomUUID():input.match(/pilot-id=([a-f0-9-]+)/)[1];
  fs.writeFileSync(first?'first.json':'second.json',JSON.stringify({pid:process.pid,uuid}));
  message='DONE\\npilot-id='+uuid;
}
if(role==='review'){
  const a=JSON.parse(fs.readFileSync('first.json'));
  const b=JSON.parse(fs.readFileSync('second.json'));
  message=a.uuid===b.uuid&&a.pid!==b.pid?'APPROVE':'CHANGES\\nПередача не состоялась';
}
console.log(JSON.stringify({message}));
`,
);
write(
  "unit.test.mjs",
  `
import fs from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
const a=JSON.parse(fs.readFileSync('first.json'));
test('UUID',()=>assert.match(a.uuid,/^[a-f0-9-]{36}$/));
if(fs.existsSync('second.json'))test('handoff',()=>{
  const b=JSON.parse(fs.readFileSync('second.json'));
  assert.notEqual(a.pid,b.pid);assert.equal(a.uuid,b.uuid);
});
`,
);
write(
  "result.mjs",
  `
import fs from 'node:fs';
const [a,b]=['first.json','second.json'].map(f=>JSON.parse(fs.readFileSync(f)));
if(a.uuid!==b.uuid||a.pid===b.pid)throw Error('handoff');
console.log('OK',a.pid,b.pid);
`,
);
run("git", "add", "--all");
run("git", "commit", "-m", "Local pilot baseline");
cli("watch", "start", "E01");
run(process.execPath, "result.mjs");
console.log("Тестовый checkpoint оставлен для просмотра в", cwd);
