import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { listTemplates } from "../src/templates/list-templates.ts";

describe("listTemplates", () => {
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

  /** 返回用户模板目录路径。 */
  const userTemplatesDir = () => join(agentDir, "ai-git-commit", "templates");

  /** 在用户模板目录中写入模板文件。 */
  async function writeUserTemplate(fileName: string): Promise<void> {
    await mkdir(userTemplatesDir(), { recursive: true });
    await writeFile(join(userTemplatesDir(), fileName), "Template content.\n", "utf8");
  }

  it("用户目录不存在时仍列出内置模板", async () => {
    const templates = await listTemplates();

    assert.deepEqual(
      templates.find((template) => template.name === "default"),
      { name: "default", source: "builtin" },
    );
  });

  it("用户模板排在内置模板之前，组内按名称排序", async () => {
    await writeUserTemplate("zeta.md");
    await writeUserTemplate("alpha.md");

    const templates = await listTemplates();

    assert.deepEqual(templates, [
      { name: "alpha", source: "user" },
      { name: "zeta", source: "user" },
      { name: "default", source: "builtin" },
    ]);
  });

  it("同名时用户模板覆盖内置模板", async () => {
    await writeUserTemplate("default.md");

    const templates = await listTemplates();
    const defaults = templates.filter((template) => template.name === "default");

    assert.deepEqual(defaults, [{ name: "default", source: "user" }]);
  });

  it("忽略非 .md 文件与非法模板名", async () => {
    await writeUserTemplate("notes.txt");
    await writeUserTemplate(".hidden.md");

    const templates = await listTemplates();
    const names = templates.map((template) => template.name);

    assert.ok(!names.includes("notes"));
    assert.ok(!names.includes(".hidden"));
  });
});
