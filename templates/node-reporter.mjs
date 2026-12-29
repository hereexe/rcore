import { writeFileSync } from "node:fs";

// Use with Node's built-in test runner and an explicit test path or glob.
export default async function* report(source) {
  let passed = 0,
    failed = 0,
    skipped = 0;
  for await (const { type, data } of source) {
    if (type !== "test:pass" && type !== "test:fail") continue;
    if (data.details?.type === "suite") continue;
    if (data.skip || data.todo) skipped++;
    else if (type === "test:fail") failed++;
    else passed++;
    yield type + " " + data.name + "\n";
    if (data.details?.error) yield String(data.details.error) + "\n";
  }
  writeFileSync(
    process.env.RCORE_REPORT,
    JSON.stringify({ passed, failed, skipped }),
    { flag: "wx" },
  );
}
