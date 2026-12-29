export type Cmd = string[];
export type Check = {
  name: string;
  cmd: Cmd;
  tests?: boolean;
  parallelGroup?: string;
  reuseOnIntegration?: boolean;
};
export type Config = {
  runner: "codex" | Cmd;
  checks: Check[];
  demo: null | { cmd: Cmd; url: string };
  git: { base: string; mode: "local" | "github"; prefix: string };
  limits: {
    sessions: number;
    minutes: number;
    tokens: number;
    timeoutSeconds: number;
  };
  rules: Record<string, string[]>;
  allowedSources: Record<string, string[]>;
};
export type Task = {
  id: string;
  goal: string;
  acceptance: string;
  paths: string[];
  risk?: boolean;
  large?: boolean;
};
export type Epic = { id: string; goal: string; demo: string[]; tasks: Task[] };
export type Phase =
  | "work"
  | "verify"
  | "review"
  | "reflect"
  | "integrate"
  | "final-review"
  | "summary"
  | "publish"
  | "checkpoint"
  | "merging"
  | "accepted"
  | "blocked";
export type Usage = {
  sessions: number;
  input: number;
  output: number;
  cached: number;
  measured: number;
  seconds: number;
  peak: number | null;
  costUSD: number | null;
  priced: number;
};
export type State = {
  repository?: string;
  project: string;
  config: Config;
  queue: Epic[];
  epic: Epic;
  index: number;
  phase: Phase;
  reason?: string;
  previous?: Phase;
  branch: string;
  base: string;
  head: string;
  reviews: Record<string, number>;
  fixes: Record<string, number>;
  usage: Usage;
  attempt: number;
  feedback: string;
  risky: boolean;
  handoff: string;
  notes: string[];
  checks: string[];
  pr?: number;
  approved?: string;
  demoPid?: number;
  lastRun?: string;
};
export function emptyUsage(): Usage {
  return {
    sessions: 0,
    input: 0,
    output: 0,
    cached: 0,
    measured: 0,
    seconds: 0,
    peak: null,
    costUSD: null,
    priced: 0,
  };
}
