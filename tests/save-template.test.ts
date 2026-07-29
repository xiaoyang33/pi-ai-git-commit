import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  removeUserTemplate,
  saveUserTemplate,
  stageUserTemplateRemoval,
  userTemplateExists,
} from "../src/templates/save-template.ts";

describe("saveUserTemplate", () => {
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

  /** 返回用户模板文件的期望路径。 */
  function userTemplatePath(name: string): string {
    return join(agentDir, "ai-git-commit", "templates", `${name}.md`);
  }

  it("自动创建目录并写入模板文件，末尾补换行", async () => {
    const path = await saveUserTemplate("gitmoji", "Use Gitmoji format only.");

    assert.equal(path, userTemplatePath("gitmoji"));
    assert.equal(await readFile(path, "utf8"), "Use Gitmoji format only.\n");
  });

  it("已有换行结尾时不重复追加", async () => {
    const path = await saveUserTemplate("plain", "Plain format.\n");

    assert.equal(await readFile(path, "utf8"), "Plain format.\n");
  });

  it("覆盖已存在的同名模板", async () => {
    await saveUserTemplate("style", "Old content.");
    const path = await saveUserTemplate("style", "New content.");

    assert.equal(await readFile(path, "utf8"), "New content.\n");
    assert.deepEqual(await readdir(join(agentDir, "ai-git-commit", "templates")), ["style.md"]);
  });

  it("未确认覆盖时拒绝并发出现的同名模板", async () => {
    const path = await saveUserTemplate("style", "Old content.");

    await assert.rejects(
      saveUserTemplate("style", "New content.", { overwrite: false }),
      /created by another process/,
    );
    assert.equal(await readFile(path, "utf8"), "Old content.\n");
  });

  it("非法模板名报错", async () => {
    await assert.rejects(saveUserTemplate("../evil", "content"), /is invalid/);
  });

  it("空内容报错", async () => {
    await assert.rejects(saveUserTemplate("empty", "   \n"), /must not be empty/);
  });

  it("userTemplateExists 检测模板是否存在", async () => {
    assert.equal(await userTemplateExists("gitmoji"), false);

    await saveUserTemplate("gitmoji", "Use Gitmoji format only.");

    assert.equal(await userTemplateExists("gitmoji"), true);
  });

  it("removeUserTemplate 删除已存在的模板文件", async () => {
    await saveUserTemplate("gitmoji", "Use Gitmoji format only.");

    const path = await removeUserTemplate("gitmoji");

    assert.equal(path, userTemplatePath("gitmoji"));
    assert.equal(await userTemplateExists("gitmoji"), false);
  });

  it("stageUserTemplateRemoval 可在后续失败时恢复原文件", async () => {
    const path = await saveUserTemplate("safe", "Keep this template.");

    const removal = await stageUserTemplateRemoval("safe");
    assert.equal(await userTemplateExists("safe"), false);
    await removal.rollback();

    assert.equal(await readFile(path, "utf8"), "Keep this template.\n");
    assert.deepEqual(await readdir(join(agentDir, "ai-git-commit", "templates")), ["safe.md"]);
  });

  it("rollback 不覆盖并发创建的同名模板", async () => {
    const path = await saveUserTemplate("safe", "Old template.");
    const removal = await stageUserTemplateRemoval("safe");
    await saveUserTemplate("safe", "Concurrent template.", { overwrite: false });

    await assert.rejects(removal.rollback(), /did not overwrite/);
    assert.equal(await readFile(path, "utf8"), "Concurrent template.\n");
    assert.equal(await readFile(removal.stagedPath, "utf8"), "Old template.\n");

    await removal.commit();
    assert.equal(await readFile(path, "utf8"), "Concurrent template.\n");
  });

  it("removeUserTemplate 模板不存在时报错", async () => {
    await assert.rejects(removeUserTemplate("missing"), /was not found/);
  });

  it("removeUserTemplate 非法模板名报错", async () => {
    await assert.rejects(removeUserTemplate("../evil"), /is invalid/);
  });
});
