import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { saveUserTemplate } from "../src/templates/save-template.ts";
import { runAddTemplateFlow } from "../src/workflows/add-template-flow.ts";
import { runCommitFlow } from "../src/workflows/commit-flow.ts";
import { runListTemplatesFlow } from "../src/workflows/list-templates-flow.ts";
import { runRemoveTemplateFlow } from "../src/workflows/remove-template-flow.ts";

describe("template workflows", () => {
  let baseDir: string;
  let agentDir: string;
  let previousAgentDirEnv: string | undefined;

  beforeEach(async () => {
    baseDir = await mkdtemp(join(tmpdir(), "ai-git-commit-workflows-"));
    agentDir = join(baseDir, "agent");
    await mkdir(agentDir);
    previousAgentDirEnv = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
  });

  afterEach(async () => {
    if (previousAgentDirEnv === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previousAgentDirEnv;
    }
    await rm(baseDir, { recursive: true, force: true });
  });

  /** 构造返回固定 Git 结果的扩展 API。 */
  function createPi(result: {
    stdout: string;
    stderr: string;
    code: number;
    killed: boolean;
  }): ExtensionAPI {
    return {
      exec: async () => result,
    } as unknown as ExtensionAPI;
  }

  /** 返回全局扩展目录。 */
  function extensionDir(): string {
    return join(agentDir, "ai-git-commit");
  }

  /** 返回用户模板路径。 */
  function templatePath(name: string): string {
    return join(extensionDir(), "templates", `${name}.md`);
  }

  /** 读取全局配置对象。 */
  async function readGlobalConfig(): Promise<Record<string, unknown>> {
    return JSON.parse(await readFile(join(extensionDir(), "ai-git-commit.json"), "utf8")) as Record<
      string,
      unknown
    >;
  }

  it("add 保存模板并在非仓库目录激活全局配置", async () => {
    const notices: string[] = [];
    const ctx = {
      cwd: baseDir,
      ui: {
        input: async () => "team",
        editor: async () => "Return one team-style message.",
        confirm: async () => true,
        notify: (message: string) => notices.push(message),
      },
    } as unknown as ExtensionCommandContext;

    await runAddTemplateFlow(
      createPi({ stdout: "", stderr: "fatal: not a git repository", code: 128, killed: false }),
      ctx,
    );

    assert.equal(await readFile(templatePath("team"), "utf8"), "Return one team-style message.\n");
    assert.deepEqual(await readGlobalConfig(), { template: "team" });
    assert.ok(notices.some((message) => message.includes("saved and activated")));
  });

  it("list 从仓库子目录切换现有项目配置", async () => {
    await saveUserTemplate("team", "Return one team-style message.");
    const projectDir = join(baseDir, "repo");
    const nestedDir = join(projectDir, "packages", "app");
    const projectConfigPath = join(projectDir, ".pi", "ai-git-commit.json");
    await mkdir(nestedDir, { recursive: true });
    await mkdir(join(projectDir, ".pi"));
    await writeFile(projectConfigPath, JSON.stringify({ template: "default", language: "zh" }));

    const ctx = {
      cwd: nestedDir,
      ui: {
        select: async (_title: string, options: string[]) =>
          options.find((option) => option === "team"),
        notify: () => undefined,
      },
    } as unknown as ExtensionCommandContext;

    await runListTemplatesFlow(
      createPi({ stdout: `${projectDir}\n`, stderr: "", code: 0, killed: false }),
      ctx,
    );

    assert.deepEqual(JSON.parse(await readFile(projectConfigPath, "utf8")), {
      template: "team",
      language: "zh",
    });
  });

  it("fallback 警告先于回退模板预算错误显示", async () => {
    const projectDir = join(baseDir, "fallback-repo");
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(
      join(projectDir, ".pi", "ai-git-commit.json"),
      JSON.stringify({ template: "missing", maxDiffChars: 1000 }),
    );
    const notices: Array<{ message: string; level: string }> = [];
    const ctx = {
      cwd: projectDir,
      ui: {
        notify: (message: string, level: string) => notices.push({ message, level }),
        setStatus: () => undefined,
      },
    } as unknown as ExtensionCommandContext;

    await assert.rejects(
      runCommitFlow(
        createPi({ stdout: `${projectDir}\n`, stderr: "", code: 0, killed: false }),
        ctx,
        "",
      ),
      /exceeding maxDiffChars \(1000\)/,
    );

    assert.equal(notices[0]?.level, "warning");
    assert.match(notices[0]?.message ?? "", /Template "missing" could not be loaded/);
  });

  it("remove 在配置清理失败时恢复已暂存模板", async () => {
    await saveUserTemplate("team", "Return one team-style message.");
    await writeFile(join(extensionDir(), "ai-git-commit.json"), "{ invalid json");
    const ctx = {
      cwd: baseDir,
      ui: {
        select: async () => "team",
        confirm: async () => true,
        notify: () => undefined,
      },
    } as unknown as ExtensionCommandContext;

    await assert.rejects(
      runRemoveTemplateFlow(
        createPi({ stdout: "", stderr: "fatal: not a git repository", code: 128, killed: false }),
        ctx,
      ),
      /not valid JSON/,
    );

    assert.equal(await readFile(templatePath("team"), "utf8"), "Return one team-style message.\n");
    assert.deepEqual(
      (await readdir(join(extensionDir(), "templates"))).filter((name) =>
        name.includes("pending-delete"),
      ),
      [],
    );
  });

  it("remove 成功后删除模板并重置全局引用", async () => {
    await saveUserTemplate("team", "Return one team-style message.");
    await writeFile(
      join(extensionDir(), "ai-git-commit.json"),
      JSON.stringify({ template: "team" }),
    );
    const ctx = {
      cwd: baseDir,
      ui: {
        select: async () => "team",
        confirm: async () => true,
        notify: () => undefined,
      },
    } as unknown as ExtensionCommandContext;

    await runRemoveTemplateFlow(
      createPi({ stdout: "", stderr: "fatal: not a git repository", code: 128, killed: false }),
      ctx,
    );

    await assert.rejects(access(templatePath("team")), /ENOENT/);
    assert.deepEqual(await readGlobalConfig(), { template: "default" });
  });
});
