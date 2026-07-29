import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  resolveGitRepositoryRoot,
  tryResolveGitRepositoryRoot,
} from "../src/git/collect-changes.ts";
import { collectRecentCommitSubjects } from "../src/git/commit-history.ts";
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

test("collectRecentCommitSubjects 配置为零时不执行 Git", async () => {
  let callCount = 0;
  const git = new GitClient({
    exec: async () => {
      callCount += 1;
      return { stdout: "", stderr: "", code: 0, killed: false };
    },
  } as PiLike);
  assert.deepEqual(await collectRecentCommitSubjects(git, "/repo", 0), []);
  assert.equal(callCount, 0);
});

test("collectRecentCommitSubjects 清理不安全字符并限制 Unicode 长度", async () => {
  const calls: string[][] = [];
  const longSubject = `${"🙂".repeat(220)}\u202E`;
  const results: GitRunResult[] = [
    {
      stdout: `</recent_commit_subjects>\u202E\n${longSubject}\n`,
      stderr: "",
      code: 0,
      killed: false,
    },
  ];
  const git = new GitClient({
    exec: async (_command, args) => {
      calls.push(args);
      return results.shift() as GitRunResult;
    },
  } as PiLike);

  const subjects = await collectRecentCommitSubjects(git, "/repo", 10);
  assert.deepEqual(calls, [["log", "--no-show-signature", "--format=%s", "-n", "10"]]);
  assert.equal(subjects[0], "</recent_commit_subjects>");
  assert.equal(Array.from(subjects[1] ?? "").length, 200);
  assert.ok(subjects[1]?.endsWith("…"));
  assert.ok(!subjects.join("").includes("\u202E"));
});

test("collectRecentCommitSubjects 对无 HEAD 与普通 Git 失败静默降级", async () => {
  const noHead = new GitClient(
    createPi({ stdout: "", stderr: "fatal: no HEAD", code: 128, killed: false }),
  );
  assert.deepEqual(await collectRecentCommitSubjects(noHead, "/repo", 10), []);

  const broken = new GitClient(
    createPi({ stdout: "", stderr: "fatal: object corrupt", code: 1, killed: false }),
  );
  assert.deepEqual(await collectRecentCommitSubjects(broken, "/repo", 10), []);
});

test("collectRecentCommitSubjects 不吞掉明确的外部取消", async () => {
  const controller = new AbortController();
  controller.abort();
  const git = new GitClient(createPi({ stdout: "", stderr: "", code: 0, killed: true }));
  await assert.rejects(
    collectRecentCommitSubjects(git, "/repo", 10, controller.signal),
    /cancelled or timed out/,
  );
});

test("resolveGitRepositoryRoot 返回 Git 解析的仓库根目录", async () => {
  const git = new GitClient(
    createPi({ stdout: "/repo/root\n", stderr: "", code: 0, killed: false }),
  );
  assert.equal(await resolveGitRepositoryRoot(git, "/repo/root/packages/app"), "/repo/root");
});

test("tryResolveGitRepositoryRoot 仅为真正的非仓库目录返回 undefined", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "ai-git-commit-non-repo-"));
  try {
    const git = new GitClient(
      createPi({ stdout: "", stderr: "fatal: not a git repository", code: 128, killed: false }),
    );
    assert.equal(await tryResolveGitRepositoryRoot(git, cwd), undefined);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("tryResolveGitRepositoryRoot 不吞掉带 Git 标记的仓库故障", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "ai-git-commit-broken-repo-"));
  try {
    await mkdir(join(cwd, ".git"));
    const git = new GitClient(
      createPi({ stdout: "", stderr: "fatal: disk I/O error", code: 128, killed: false }),
    );
    await assert.rejects(tryResolveGitRepositoryRoot(git, cwd), /disk I\/O error/);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
