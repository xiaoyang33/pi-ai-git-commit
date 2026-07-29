import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { loadCommitConfig } from "../src/config/load-config.ts";

describe("loadCommitConfig", () => {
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

  /** 写入全局配置文件（位于 <agentDir>/ai-git-commit/ 子目录）。 */
  async function writeGlobalConfig(value: unknown): Promise<void> {
    await mkdir(join(agentDir, "ai-git-commit"), { recursive: true });
    await writeFile(
      join(agentDir, "ai-git-commit", "ai-git-commit.json"),
      JSON.stringify(value),
      "utf8",
    );
  }

  /** 写入项目级配置文件。 */
  async function writeProjectConfig(value: unknown): Promise<void> {
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(join(projectDir, ".pi", "ai-git-commit.json"), JSON.stringify(value), "utf8");
  }

  it("没有任何用户配置时返回包内默认值", async () => {
    const config = await loadCommitConfig(projectDir);

    assert.equal(config.template, "default");
    assert.equal(config.language, "en");
    assert.equal(config.changeSource, "auto");
    assert.equal(config.provider, null);
    assert.equal(config.model, null);
    assert.equal(config.instructions, null);
    assert.equal(config.commitHistoryCount, 0);
    assert.equal(config.signoff, false);
    assert.equal(config.timeoutMs, null);
  });

  it("新增字段可被各层配置覆盖并校验", async () => {
    await writeGlobalConfig({ instructions: "Never use emoji.", signoff: true });
    await writeProjectConfig({ commitHistoryCount: 10, timeoutMs: 30_000 });

    const config = await loadCommitConfig(projectDir);

    assert.equal(config.instructions, "Never use emoji.");
    assert.equal(config.signoff, true);
    assert.equal(config.commitHistoryCount, 10);
    assert.equal(config.timeoutMs, 30_000);
  });

  it("新增字段非法值时报错", async () => {
    await writeProjectConfig({ instructions: "   " });
    await assert.rejects(loadCommitConfig(projectDir), /instructions must be a non-empty string/);

    await writeProjectConfig({ instructions: "x".repeat(16_001) });
    await assert.rejects(loadCommitConfig(projectDir), /instructions must not exceed 16000/);

    await writeProjectConfig({ commitHistoryCount: 51 });
    await assert.rejects(loadCommitConfig(projectDir), /commitHistoryCount must be an integer/);

    await writeProjectConfig({ signoff: "yes" });
    await assert.rejects(loadCommitConfig(projectDir), /signoff must be a boolean/);

    await writeProjectConfig({ timeoutMs: 500 });
    await assert.rejects(loadCommitConfig(projectDir), /timeoutMs must be an integer/);
  });

  it("全局配置覆盖默认值", async () => {
    await writeGlobalConfig({ language: "zh", maxDiffChars: 20_000 });

    const config = await loadCommitConfig(projectDir);

    assert.equal(config.language, "zh");
    assert.equal(config.maxDiffChars, 20_000);
    assert.equal(config.changeSource, "auto");
  });

  it("项目级配置优先于全局配置", async () => {
    await writeGlobalConfig({ language: "zh", changeSource: "staged" });
    await writeProjectConfig({ language: "en" });

    const config = await loadCommitConfig(projectDir);

    assert.equal(config.language, "en");
    assert.equal(config.changeSource, "staged");
  });

  it("未传入项目目录时不读取项目级配置", async () => {
    await writeGlobalConfig({ language: "zh" });
    await writeProjectConfig({ language: "en" });

    const config = await loadCommitConfig();

    assert.equal(config.language, "zh");
  });

  it("支持新增的语言枚举值", async () => {
    await writeProjectConfig({ language: "ja" });

    const config = await loadCommitConfig(projectDir);

    assert.equal(config.language, "ja");
  });

  it("项目级配置字段非法时报错并包含项目配置路径", async () => {
    await writeProjectConfig({ language: "jp" });

    await assert.rejects(loadCommitConfig(projectDir), (error: Error) => {
      assert.match(error.message, /language must be one of en, zh, ja, ko, de, fr/);
      assert.ok(error.message.includes(join(projectDir, ".pi", "ai-git-commit.json")));
      return true;
    });
  });

  it("项目级配置为非法 JSON 时报错", async () => {
    await mkdir(join(projectDir, ".pi"), { recursive: true });
    await writeFile(join(projectDir, ".pi", "ai-git-commit.json"), "{ not json", "utf8");

    await assert.rejects(loadCommitConfig(projectDir), /is not valid JSON/);
  });

  it("template 字段可被各层配置覆盖", async () => {
    await writeGlobalConfig({ template: "team-style" });

    const config = await loadCommitConfig(projectDir);

    assert.equal(config.template, "team-style");
  });

  it("template 字段为非法模板名时报错", async () => {
    await writeProjectConfig({ template: "../evil" });
    await assert.rejects(loadCommitConfig(projectDir), /template must be a template name/);

    await writeProjectConfig({ template: "" });
    await assert.rejects(loadCommitConfig(projectDir), /template must be a template name/);
  });

  it("已移除的 prompt 字段出现时报错并提示迁移", async () => {
    await writeProjectConfig({ prompt: "custom prompt" });

    await assert.rejects(loadCommitConfig(projectDir), /prompt field has been removed/);
  });

  it("provider 与 model 跨层配置不成对时报错", async () => {
    await writeGlobalConfig({ provider: "openai", model: "gpt-x" });
    await writeProjectConfig({ model: null });

    await assert.rejects(loadCommitConfig(projectDir), /must be configured together/);
  });
});
