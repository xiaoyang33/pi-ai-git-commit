import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  assertTemplateWithinBudget,
  isValidTemplateName,
  loadTemplate,
  loadTemplateContent,
} from "../src/templates/load-template.ts";

describe("isValidTemplateName", () => {
  it("接受安全的模板文件名", () => {
    assert.equal(isValidTemplateName("default"), true);
    assert.equal(isValidTemplateName("team-style_v2.1"), true);
    assert.equal(isValidTemplateName("A1"), true);
  });

  it("拒绝路径穿越和非法字符", () => {
    assert.equal(isValidTemplateName(""), false);
    assert.equal(isValidTemplateName(".hidden"), false);
    assert.equal(isValidTemplateName("../evil"), false);
    assert.equal(isValidTemplateName("a/b"), false);
    assert.equal(isValidTemplateName("a\\b"), false);
    assert.equal(isValidTemplateName("a".repeat(65)), false);
  });

  it("拒绝 Windows 保留设备名", () => {
    for (const name of ["CON", "nul", "PRN.txt", "COM1", "lpt9.style"]) {
      assert.equal(isValidTemplateName(name), false, name);
    }
  });
});

describe("loadTemplateContent", () => {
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

  /** 写入用户模板文件（位于 <agentDir>/ai-git-commit/templates/ 目录）。 */
  async function writeUserTemplate(name: string, content: string): Promise<void> {
    const templatesDir = join(agentDir, "ai-git-commit", "templates");
    await mkdir(templatesDir, { recursive: true });
    await writeFile(join(templatesDir, `${name}.md`), content, "utf8");
  }

  it("加载包内内置 default 模板", async () => {
    const content = await loadTemplateContent("default");

    assert.ok(content.startsWith("You are an expert Git commit message writer."));
    assert.ok(content.includes("OUTPUT CONTRACT"));
  });

  it("用户模板目录优先于包内内置模板", async () => {
    await writeUserTemplate("default", "Custom user prompt.");

    const content = await loadTemplateContent("default");

    assert.equal(content, "Custom user prompt.");
  });

  it("加载用户自定义模板", async () => {
    await writeUserTemplate("gitmoji", "Use Gitmoji format only.");

    const content = await loadTemplateContent("gitmoji");

    assert.equal(content, "Use Gitmoji format only.");
  });

  it("模板不存在时回退到内置 default 模板", async () => {
    const content = await loadTemplateContent("missing");

    assert.ok(content.startsWith("You are an expert Git commit message writer."));
  });

  it("模板文件内容为空时回退到内置 default 模板", async () => {
    await writeUserTemplate("empty", "   \n");

    const template = await loadTemplate("empty");

    assert.ok(template.content.startsWith("You are an expert Git commit message writer."));
    assert.equal(template.requestedName, "empty");
    assert.equal(template.resolvedName, "default");
    assert.match(template.fallbackReason ?? "", /is empty/);
  });

  it("用户 default 模板为空时保持失败", async () => {
    await writeUserTemplate("default", "   \n");

    await assert.rejects(loadTemplate("default"), /is empty/);
  });

  it("按 Unicode 字符使用 maxDiffChars 校验模板预算", () => {
    const template = {
      content: "🙂🙂🙂",
      requestedName: "emoji",
      resolvedName: "emoji",
    };

    assert.doesNotThrow(() => assertTemplateWithinBudget(template, 3));
    assert.throws(() => assertTemplateWithinBudget(template, 2), /3 Unicode characters/);
  });

  it("非法模板名回退到内置 default 模板", async () => {
    const content = await loadTemplateContent("../evil");

    assert.ok(content.startsWith("You are an expert Git commit message writer."));
  });
});
