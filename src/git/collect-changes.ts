import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readlink } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import type {
  ChangeSource,
  GitChangeContext,
  ResolvedChangeSource,
} from "../types.ts";
import {
  buildPromptChangeContent,
  splitTrackedDiff,
  truncateTextToBudget,
  type ChangeSummarySection,
  type RawFileDiff,
} from "./build-prompt-content.ts";
import { GitClient } from "./git-client.ts";

interface UntrackedDiffResult {
  entries: RawFileDiff[];
  truncated: boolean;
}

/** 将 NUL 分隔的 Git 输出解析为路径数组。 */
function parseNulList(output: string): string[] {
  return output.split("\0").filter((value) => value.length > 0);
}

/** 判断错误是否为文件不存在。 */
function isMissingFileError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

/** 对普通文件做流式 SHA-256，避免把大文件完整读入内存。 */
async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  const stream = createReadStream(path);
  for await (const chunk of stream) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

/** 为一个仓库相对路径创建可重复的内容快照。 */
async function snapshotPath(root: string, path: string): Promise<string> {
  const absolutePath = resolve(root, path);
  const relativePath = relative(root, absolutePath);
  if (
    relativePath === ".." ||
    relativePath.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
    isAbsolute(relativePath)
  ) {
    return `${JSON.stringify(path)}:outside-repository`;
  }

  try {
    const stat = await lstat(absolutePath);
    if (stat.isSymbolicLink()) {
      return `${JSON.stringify(path)}:symlink:${await readlink(absolutePath)}`;
    }
    if (stat.isFile()) {
      return `${JSON.stringify(path)}:file:${await hashFile(absolutePath)}`;
    }
    if (stat.isDirectory()) {
      return `${JSON.stringify(path)}:directory`;
    }
    return `${JSON.stringify(path)}:special:${stat.mode}`;
  } catch (error) {
    if (isMissingFileError(error)) {
      return `${JSON.stringify(path)}:missing`;
    }
    throw error;
  }
}

/** 获取当前 HEAD 标识；未创建首个提交时返回占位值。 */
async function getHead(
  git: GitClient,
  root: string,
  signal?: AbortSignal,
): Promise<string> {
  const result = await git.run(["rev-parse", "HEAD"], {
    cwd: root,
    signal,
    acceptedExitCodes: [0, 128],
  });
  return result.code === 0 ? result.stdout.trim() : "<unborn>";
}

/** 获取适合展示的当前分支名称。 */
async function getBranch(
  git: GitClient,
  root: string,
  signal?: AbortSignal,
): Promise<string> {
  const symbolic = await git.run(["symbolic-ref", "--short", "-q", "HEAD"], {
    cwd: root,
    signal,
    acceptedExitCodes: [0, 1],
  });
  if (symbolic.stdout.trim()) {
    return symbolic.stdout.trim();
  }

  const detached = await git.run(["rev-parse", "--short", "HEAD"], {
    cwd: root,
    signal,
    acceptedExitCodes: [0, 128],
  });
  return detached.code === 0 ? `HEAD:${detached.stdout.trim()}` : "未创建提交";
}

/** 收集所有未跟踪文件的伪 diff，并单独限制每个文件的原始体积。 */
async function collectUntrackedDiffs(
  git: GitClient,
  root: string,
  files: string[],
  maxChars: number,
  signal?: AbortSignal,
): Promise<UntrackedDiffResult> {
  const entries: RawFileDiff[] = [];
  let truncated = false;

  for (const path of files) {
    const result = await git.run(
      [
        "diff",
        "--no-index",
        "--no-ext-diff",
        "--no-textconv",
        "--",
        "/dev/null",
        path,
      ],
      {
        cwd: root,
        signal,
        acceptedExitCodes: [0, 1],
        timeout: 30_000,
      },
    );
    const limited = truncateTextToBudget(
      result.stdout.trim() || "（无可展示的文本差异）",
      maxChars,
      "\n[该未跟踪文件的中间内容已省略]\n",
    );
    truncated ||= limited.truncated;
    entries.push({
      source: "未跟踪文件",
      path,
      diff: limited.text,
    });
  }

  return { entries, truncated };
}

/** 收集一个 tracked 变更来源的文件状态、统计和特殊操作摘要。 */
async function collectTrackedSummary(
  git: GitClient,
  root: string,
  title: string,
  cached: boolean,
  signal?: AbortSignal,
): Promise<ChangeSummarySection> {
  const baseArgs = cached ? ["diff", "--cached"] : ["diff"];
  const [nameStatus, statSummary] = await Promise.all([
    git.run(
      [...baseArgs, "--name-status", "--no-ext-diff", "--no-textconv", "--"],
      { cwd: root, signal, timeout: 30_000 },
    ),
    git.run(
      [...baseArgs, "--stat", "--summary", "--no-ext-diff", "--no-textconv", "--"],
      { cwd: root, signal, timeout: 30_000 },
    ),
  ]);

  return {
    title,
    nameStatus: nameStatus.stdout,
    statSummary: statSummary.stdout,
  };
}

/** 为未跟踪文件构建不依赖文件内容的完整状态摘要。 */
function createUntrackedSummary(files: string[]): ChangeSummarySection {
  return {
    title: "未跟踪文件摘要",
    nameStatus: files.map((path) => `A\t${JSON.stringify(path)}`).join("\n"),
    statSummary: `共 ${files.length} 个未跟踪文件；详细内容按文件预算展示。`,
  };
}

/** 根据配置和暂存状态解析本次实际使用的变更来源。 */
function resolveChangeSource(
  requestedSource: ChangeSource,
  hasStagedChanges: boolean,
): ResolvedChangeSource {
  if (requestedSource === "auto") {
    return hasStagedChanges ? "staged" : "all";
  }
  return requestedSource;
}

/** 创建能检测生成期间仓库变化的快照指纹。 */
async function createFingerprint(
  git: GitClient,
  root: string,
  resolvedSource: ResolvedChangeSource,
  changedPaths: string[],
  statusPorcelain: string,
  signal?: AbortSignal,
): Promise<string> {
  const hash = createHash("sha256");
  hash.update(resolvedSource);
  hash.update("\0");
  hash.update(await getHead(git, root, signal));
  hash.update("\0");

  if (resolvedSource === "staged") {
    const indexTree = await git.run(["write-tree"], { cwd: root, signal });
    hash.update(indexTree.stdout.trim());
    return hash.digest("hex");
  }

  hash.update(statusPorcelain);
  for (const path of [...new Set(changedPaths)].sort((left, right) => left.localeCompare(right))) {
    hash.update("\0");
    hash.update(await snapshotPath(root, path));
  }
  return hash.digest("hex");
}

/**
 * 收集指定来源的 Git 变化、提示词差异以及提交前一致性指纹。
 */
export async function collectGitChanges(
  git: GitClient,
  cwd: string,
  requestedSource: ChangeSource,
  maxDiffChars: number,
  signal?: AbortSignal,
): Promise<GitChangeContext> {
  const rootResult = await git.run(["rev-parse", "--show-toplevel"], {
    cwd,
    signal,
  });
  const root = rootResult.stdout.trim();

  const conflicts = parseNulList(
    (
      await git.run(["diff", "--name-only", "--diff-filter=U", "-z", "--"], {
        cwd: root,
        signal,
      })
    ).stdout,
  );
  if (conflicts.length > 0) {
    throw new Error(`The repository has unresolved conflicts: ${conflicts.map((path) => JSON.stringify(path)).join(", ")}.`);
  }

  const [stagedResult, worktreeResult, untrackedResult, statusResult, branch] =
    await Promise.all([
      git.run(["diff", "--cached", "--name-only", "-z", "--"], {
        cwd: root,
        signal,
      }),
      git.run(["diff", "--name-only", "-z", "--"], {
        cwd: root,
        signal,
      }),
      git.run(["ls-files", "--others", "--exclude-standard", "-z"], {
        cwd: root,
        signal,
      }),
      git.run(["status", "--porcelain=v1", "-z", "--untracked-files=all"], {
        cwd: root,
        signal,
      }),
      getBranch(git, root, signal),
    ]);

  const stagedFiles = parseNulList(stagedResult.stdout);
  const worktreeFiles = parseNulList(worktreeResult.stdout);
  const untrackedFiles = parseNulList(untrackedResult.stdout);
  const resolvedSource = resolveChangeSource(requestedSource, stagedFiles.length > 0);

  if (resolvedSource === "staged" && stagedFiles.length === 0) {
    throw new Error("The staging area has no changes to commit. Run git add first, or set changeSource to auto/all.");
  }
  if (
    resolvedSource === "all" &&
    stagedFiles.length === 0 &&
    worktreeFiles.length === 0 &&
    untrackedFiles.length === 0
  ) {
    throw new Error("The current Git repository has no changes to commit.");
  }

  const summarySections: ChangeSummarySection[] = [];
  const fileDiffs: RawFileDiff[] = [];
  let sourceWasTruncated = false;

  if (stagedFiles.length > 0) {
    const [stagedDiff, stagedSummary] = await Promise.all([
      git.run(
        ["diff", "--cached", "--no-ext-diff", "--no-textconv", "--"],
        { cwd: root, signal, timeout: 30_000 },
      ),
      collectTrackedSummary(git, root, "暂存区变更摘要", true, signal),
    ]);
    summarySections.push(stagedSummary);
    fileDiffs.push(
      ...splitTrackedDiff("暂存区变更", stagedFiles, stagedDiff.stdout),
    );
  }

  if (resolvedSource === "all") {
    if (worktreeFiles.length > 0) {
      const [worktreeDiff, worktreeSummary] = await Promise.all([
        git.run(["diff", "--no-ext-diff", "--no-textconv", "--"], {
          cwd: root,
          signal,
          timeout: 30_000,
        }),
        collectTrackedSummary(
          git,
          root,
          "工作区未暂存变更摘要",
          false,
          signal,
        ),
      ]);
      summarySections.push(worktreeSummary);
      fileDiffs.push(
        ...splitTrackedDiff(
          "工作区未暂存变更",
          worktreeFiles,
          worktreeDiff.stdout,
        ),
      );
    }

    if (untrackedFiles.length > 0) {
      summarySections.push(createUntrackedSummary(untrackedFiles));
      const untrackedDiffs = await collectUntrackedDiffs(
        git,
        root,
        untrackedFiles,
        maxDiffChars,
        signal,
      );
      fileDiffs.push(...untrackedDiffs.entries);
      sourceWasTruncated = untrackedDiffs.truncated;
    }
  }

  const promptContent = buildPromptChangeContent(
    summarySections,
    fileDiffs,
    maxDiffChars,
  );
  const changedPaths =
    resolvedSource === "staged"
      ? stagedFiles
      : [...stagedFiles, ...worktreeFiles, ...untrackedFiles];
  const fingerprint = await createFingerprint(
    git,
    root,
    resolvedSource,
    changedPaths,
    statusResult.stdout,
    signal,
  );

  return {
    root,
    branch,
    requestedSource,
    resolvedSource,
    stagedFiles,
    worktreeFiles,
    untrackedFiles,
    promptSummary: promptContent.summary,
    promptDiff: promptContent.diff,
    diffTruncated: sourceWasTruncated || promptContent.truncated,
    fingerprint,
  };
}
