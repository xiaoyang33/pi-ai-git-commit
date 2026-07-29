import assert from "node:assert/strict";
import { test } from "node:test";

import { GitClient, formatGitError, type GitRunResult } from "../src/git/git-client.ts";

type PiLike = ConstructorParameters<typeof GitClient>[0];

/** 构造返回固定结果的 pi.exec 桩实现。 */
function createPi(result: GitRunResult): PiLike {
  return {
    exec: async () => result,
  } as unknown as PiLike;
}

test("formatGitError 优先展示清洗后的 stderr", () => {
  const detail = formatGitError({
    stdout: "",
    stderr: "\u001B[31mhook failed\u001B[0m\r\n",
    code: 1,
    killed: false,
  });
  assert.equal(detail, "stderr:\nhook failed");
});

test("formatGitError 输出均为空时回退到退出码", () => {
  const detail = formatGitError({ stdout: "", stderr: "", code: 3, killed: false });
  assert.equal(detail, "exit code 3");
});

test("formatGitError 截断超长输出并保留首尾", () => {
  const detail = formatGitError({
    stdout: "",
    stderr: `HEAD${"x".repeat(10_000)}TAIL`,
    code: 1,
    killed: false,
  });
  assert.ok(detail.length <= 4_100);
  assert.ok(detail.includes("omitted"));
  assert.ok(detail.includes("HEAD"));
  assert.ok(detail.endsWith("TAIL"));
});

test("GitClient.run 接受默认退出码 0", async () => {
  const git = new GitClient(createPi({ stdout: "ok", stderr: "", code: 0, killed: false }));
  const result = await git.run(["status"]);
  assert.equal(result.stdout, "ok");
});

test("GitClient.run 拒绝未被接受的退出码", async () => {
  const git = new GitClient(
    createPi({ stdout: "", stderr: "fatal: broken", code: 128, killed: false }),
  );
  await assert.rejects(git.run(["status"]), /fatal: broken/);
});

test("GitClient.run 允许显式接受非零退出码", async () => {
  const git = new GitClient(createPi({ stdout: "", stderr: "", code: 1, killed: false }));
  const result = await git.run(["diff", "--quiet"], { acceptedExitCodes: [0, 1] });
  assert.equal(result.code, 1);
});

test("GitClient.run 对被终止的命令抛出超时错误", async () => {
  const git = new GitClient(createPi({ stdout: "", stderr: "", code: 0, killed: true }));
  await assert.rejects(git.run(["status"]), /cancelled or timed out/);
});
