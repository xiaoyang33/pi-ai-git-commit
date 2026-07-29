import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  resetTemplateReferences,
  setActiveTemplate,
  setGlobalTemplate,
} from "../src/config/update-config.ts";

describe("setGlobalTemplate", () => {
  let agentDir: string;
  let previousAgentDirEnv: string | undefined;

  beforeEach(async () => {
    agentDir = await mkdtemp(join(tmpdir(), "ai-git-commit-agent-"));
    previousAgentDirEnv = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
  });

  afterEach(async () => {
    if (previousAgentDirEnv === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previousAgentDirEnv;
    }
    await rm(agentDir, { recursive: true, force: true });
  });

  const configPath = () => join(agentDir, "ai-git-commit", "ai-git-commit.json");

  /** 读取并解析全局配置文件。 */
  async function readConfig(): Promise<Record<string, unknown>> {
    return JSON.parse(await readFile(configPath(), "utf8")) as Record<string, unknown>;
  }

  it("配置文件不存在时创建目录和文件", async () => {
    await setGlobalTemplate("gitmoji");

    assert.deepEqual(await readConfig(), { template: "gitmoji" });
  });

  it("保留已有配置字段只更新 template", async () => {
    await mkdir(join(agentDir, "ai-git-commit"), { recursive: true });
    await writeFile(
      configPath(),
      JSON.stringify({ language: "zh", provider: "newapi", model: "m1", template: "old" }),
      "utf8",
    );

    await setGlobalTemplate("team-style");

    assert.deepEqual(await readConfig(), {
      language: "zh",
      provider: "newapi",
      model: "m1",
      template: "team-style",
    });
  });

  it("非法模板名报错且不写文件", async () => {
    await assert.rejects(setGlobalTemplate("../evil"), /is invalid/);

    await assert.rejects(readFile(configPath(), "utf8"), /ENOENT/);
  });

  it("配置文件为非法 JSON 时报错", async () => {
    await mkdir(join(agentDir, "ai-git-commit"), { recursive: true });
    await writeFile(configPath(), "{ not json", "utf8");

    await assert.rejects(setGlobalTemplate("gitmoji"), /is not valid JSON/);
  });
});

describe("setActiveTemplate", () => {
  let agentDir: string;
  let projectDir: string;
  let previousAgentDirEnv: string | undefined;

  beforeEach(async () => {
    agentDir = await mkdtemp(join(tmpdir(), "ai-git-commit-agent-"));
    projectDir = await mkdtemp(join(tmpdir(), "ai-git-commit-project-"));
    previousAgentDirEnv = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
  });

  afterEach(async () => {
    if (previousAgentDirEnv === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previousAgentDirEnv;
    }
    await rm(agentDir, { recursive: true, force: true });
    await rm(projectDir, { recursive: true, force: true });
  });

  const globalConfigPath = () => join(agentDir, "ai-git-commit", "ai-git-commit.json");
  const projectConfigPath = () => join(projectDir, ".pi", "ai-git-commit.json");

  /** 读取并解析指定路径的配置文件。 */
  async function readConfigAt(path: string): Promise<Record<string, unknown>> {
    return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  }

  it("项目配置文件存在时更新项目层并保留其他字段", async () => {
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(
      projectConfigPath(),
      JSON.stringify({ language: "zh", template: "old" }),
      "utf8",
    );

    const target = await setActiveTemplate("gitmoji", projectDir);

    assert.deepEqual(target, { path: projectConfigPath(), scope: "project" });
    assert.deepEqual(await readConfigAt(projectConfigPath()), {
      language: "zh",
      template: "gitmoji",
    });
    await assert.rejects(readFile(globalConfigPath(), "utf8"), /ENOENT/);
  });

  it("项目配置文件不存在时写入全局配置", async () => {
    const target = await setActiveTemplate("gitmoji", projectDir);

    assert.deepEqual(target, { path: globalConfigPath(), scope: "global" });
    assert.deepEqual(await readConfigAt(globalConfigPath()), { template: "gitmoji" });
    await assert.rejects(readFile(projectConfigPath(), "utf8"), /ENOENT/);
  });

  it("未提供项目目录时写入全局配置，全局文件不存在则创建", async () => {
    const target = await setActiveTemplate("team-style");

    assert.deepEqual(target, { path: globalConfigPath(), scope: "global" });
    assert.deepEqual(await readConfigAt(globalConfigPath()), { template: "team-style" });
  });

  it("非法模板名报错且不写任何文件", async () => {
    await assert.rejects(setActiveTemplate("../evil", projectDir), /is invalid/);

    await assert.rejects(readFile(projectConfigPath(), "utf8"), /ENOENT/);
    await assert.rejects(readFile(globalConfigPath(), "utf8"), /ENOENT/);
  });
});

describe("resetTemplateReferences", () => {
  let agentDir: string;
  let projectDir: string;
  let previousAgentDirEnv: string | undefined;

  beforeEach(async () => {
    agentDir = await mkdtemp(join(tmpdir(), "ai-git-commit-agent-"));
    projectDir = await mkdtemp(join(tmpdir(), "ai-git-commit-project-"));
    previousAgentDirEnv = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
  });

  afterEach(async () => {
    if (previousAgentDirEnv === undefined) {
      delete process.env.PI_CODING_AGENT_DIR;
    } else {
      process.env.PI_CODING_AGENT_DIR = previousAgentDirEnv;
    }
    await rm(agentDir, { recursive: true, force: true });
    await rm(projectDir, { recursive: true, force: true });
  });

  const globalConfigPath = () => join(agentDir, "ai-git-commit", "ai-git-commit.json");
  const projectConfigPath = () => join(projectDir, ".pi", "ai-git-commit.json");

  /** 读取并解析指定路径的配置文件。 */
  async function readConfigAt(path: string): Promise<Record<string, unknown>> {
    return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  }

  it("项目和全局都引用被删模板时同时回退到 default", async () => {
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(
      projectConfigPath(),
      JSON.stringify({ language: "zh", template: "gitmoji" }),
      "utf8",
    );
    await mkdir(join(agentDir, "ai-git-commit"), { recursive: true });
    await writeFile(globalConfigPath(), JSON.stringify({ template: "gitmoji" }), "utf8");

    const updated = await resetTemplateReferences("gitmoji", projectDir);

    assert.deepEqual(updated, [projectConfigPath(), globalConfigPath()]);
    assert.deepEqual(await readConfigAt(projectConfigPath()), {
      language: "zh",
      template: "default",
    });
    assert.deepEqual(await readConfigAt(globalConfigPath()), { template: "default" });
  });

  it("未引用被删模板的配置层保持不动", async () => {
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(projectConfigPath(), JSON.stringify({ template: "other" }), "utf8");

    const updated = await resetTemplateReferences("gitmoji", projectDir);

    assert.deepEqual(updated, []);
    assert.deepEqual(await readConfigAt(projectConfigPath()), { template: "other" });
    await assert.rejects(readFile(globalConfigPath(), "utf8"), /ENOENT/);
  });

  it("配置文件不存在时不创建文件", async () => {
    const updated = await resetTemplateReferences("gitmoji", projectDir);

    assert.deepEqual(updated, []);
    await assert.rejects(readFile(projectConfigPath(), "utf8"), /ENOENT/);
    await assert.rejects(readFile(globalConfigPath(), "utf8"), /ENOENT/);
  });

  it("未提供项目目录时只检查全局配置", async () => {
    await mkdir(join(agentDir, "ai-git-commit"), { recursive: true });
    await writeFile(globalConfigPath(), JSON.stringify({ template: "gitmoji" }), "utf8");

    const updated = await resetTemplateReferences("gitmoji");

    assert.deepEqual(updated, [globalConfigPath()]);
    assert.deepEqual(await readConfigAt(globalConfigPath()), { template: "default" });
  });
});
