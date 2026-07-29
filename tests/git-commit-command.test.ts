import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { registerGitCommitCommand } from "../src/commands/git-commit-command.ts";

interface UiCounters {
  input: number;
  select: number;
  waitForIdle: number;
}

type CommandOptions = Parameters<ExtensionAPI["registerCommand"]>[1];

describe("registerGitCommitCommand", () => {
  let agentDir: string;
  let previousAgentDirEnv: string | undefined;
  let command: CommandOptions | undefined;
  let counters: UiCounters;
  let notices: Array<{ message: string; level: string }>;
  let pi: ExtensionAPI;
  let ctx: ExtensionCommandContext;

  beforeEach(async () => {
    agentDir = await mkdtemp(join(tmpdir(), "ai-git-commit-command-"));
    previousAgentDirEnv = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    counters = { input: 0, select: 0, waitForIdle: 0 };
    notices = [];

    pi = {
      registerCommand: (_name: string, options: CommandOptions) => {
        command = options;
      },
      exec: async () => ({
        stdout: "",
        stderr: "fatal: not a git repository",
        code: 128,
        killed: false,
      }),
    } as unknown as ExtensionAPI;

    ctx = {
      hasUI: true,
      mode: "tui",
      cwd: agentDir,
      waitForIdle: async () => {
        counters.waitForIdle += 1;
      },
      ui: {
        input: async () => {
          counters.input += 1;
          return undefined;
        },
        select: async () => {
          counters.select += 1;
          return undefined;
        },
        notify: (message: string, level: string) => {
          notices.push({ message, level });
        },
        setStatus: () => undefined,
      },
    } as unknown as ExtensionCommandContext;

    registerGitCommitCommand(pi);
  });

  afterEach(async () => {
    if (previousAgentDirEnv === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previousAgentDirEnv;
    }
    await rm(agentDir, { recursive: true, force: true });
  });

  /** 返回当前测试注册的命令。 */
  function getCommand(): CommandOptions {
    assert.ok(command);
    return command;
  }

  it("仅将无参数 add/list/remove 识别为模板快捷命令", async () => {
    await getCommand().handler("add", ctx);
    assert.equal(counters.input, 1);
    assert.equal(counters.waitForIdle, 0);

    await getCommand().handler("list", ctx);
    assert.equal(counters.select, 1);
    assert.equal(counters.waitForIdle, 0);

    await getCommand().handler("remove", ctx);
    assert.equal(counters.waitForIdle, 0);
    assert.ok(notices.some(({ message }) => message.includes("No user templates to remove")));
  });

  it("带参数的 add/list/remove 保持为一次性提交指令", async () => {
    for (const instruction of ["add a scope", "list changed files", "remove emoji"]) {
      await getCommand().handler(instruction, ctx);
    }

    assert.equal(counters.input, 0);
    assert.equal(counters.select, 0);
    assert.equal(counters.waitForIdle, 3);
    assert.equal(
      notices.filter(
        ({ message, level }) => level === "error" && message.includes("not a git repository"),
      ).length,
      3,
    );
  });

  it("参数补全只提供无参数快捷命令", async () => {
    const getCompletions = getCommand().getArgumentCompletions;
    assert.ok(getCompletions);

    const root = await getCompletions("re");
    assert.deepEqual(root, [
      {
        value: "remove",
        label: "remove",
        description: "Remove a user template",
      },
    ]);
    assert.equal(await getCompletions("remove "), null);
  });
});
