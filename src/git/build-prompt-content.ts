interface TruncatedText {
  text: string;
  truncated: boolean;
}

export interface ChangeSummarySection {
  title: string;
  nameStatus: string;
  statSummary: string;
}

export interface RawFileDiff {
  source: string;
  path: string;
  diff: string;
}

export interface PromptChangeContent {
  summary: string;
  diff: string;
  truncated: boolean;
}

const MAX_SUMMARY_CHARS = 12_000;
const SUMMARY_BUDGET_RATIO = 0.2;
const MIN_SUMMARY_CHARS = 500;
const BASE64_SEQUENCE = /[A-Za-z0-9+/]{256,}={0,2}/g;
const LOCKFILE_NAMES = new Set([
  "bun.lock",
  "bun.lockb",
  "cargo.lock",
  "composer.lock",
  "flake.lock",
  "gemfile.lock",
  "go.sum",
  "package-lock.json",
  "packages.lock.json",
  "pnpm-lock.yaml",
  "poetry.lock",
  "pubspec.lock",
  "uv.lock",
  "yarn.lock",
]);
const COMPRESSED_OR_BINARY_EXTENSIONS = /\.(?:7z|avi|bmp|br|bz2|class|dll|dmg|eot|exe|flac|gif|gz|ico|jar|jpe?g|mov|mp3|mp4|o|otf|pdf|png|so|tar|tgz|ttf|wav|webm|webp|woff2?|xz|zip)$/i;
const MINIFIED_OR_MAP_FILE = /(?:\.min\.(?:css|js)|\.map)$/i;

/** 使用 JSON 字符串形式安全展示不可信文件路径。 */
function formatPath(path: string): string {
  return JSON.stringify(path);
}

/** 在严格字符预算内保留文本首尾，并明确标记中间省略。 */
export function truncateTextToBudget(
  text: string,
  maxChars: number,
  notice = "\n[中间内容已由 pi-ai-commit 截断]\n",
): TruncatedText {
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }
  if (maxChars <= 0) {
    return { text: "", truncated: true };
  }
  if (maxChars <= notice.length + 2) {
    return { text: text.slice(0, maxChars), truncated: true };
  }

  const available = maxChars - notice.length;
  const headLength = Math.ceil(available / 2);
  const tailLength = Math.floor(available / 2);
  return {
    text: `${text.slice(0, headLength)}${notice}${text.slice(-tailLength)}`,
    truncated: true,
  };
}

/** 判断文件是否为应压缩展示的依赖锁文件。 */
function isLockfile(path: string): boolean {
  const normalized = path.replaceAll("\\", "/").toLowerCase();
  const name = normalized.slice(normalized.lastIndexOf("/") + 1);
  return LOCKFILE_NAMES.has(name);
}

/** 判断文件路径是否通常只包含高噪声压缩或映射内容。 */
function isCompressedOrBinaryPath(path: string): boolean {
  return (
    MINIFIED_OR_MAP_FILE.test(path) ||
    COMPRESSED_OR_BINARY_EXTENSIONS.test(path)
  );
}

/** 判断 Git diff 是否表示二进制补丁。 */
function isBinaryDiff(diff: string): boolean {
  return /(?:^|\n)(?:Binary files .* differ|GIT binary patch)(?:\n|$)/.test(diff);
}

/** 过滤单行中的长 Base64 片段，并限制异常超长行。 */
function sanitizeDiffLine(line: string): { text: string; filtered: boolean } {
  let filtered = false;
  const withoutBase64 = line.replace(BASE64_SEQUENCE, () => {
    filtered = true;
    return "[BASE64_CONTENT_OMITTED]";
  });

  if (withoutBase64.length <= 4_000) {
    return { text: withoutBase64, filtered };
  }

  return {
    text: `${withoutBase64.slice(0, 2_000)}...[超长行剩余内容已省略]`,
    filtered: true,
  };
}

/** 按文件类型和内容过滤不利于模型理解的高噪声 diff。 */
function sanitizeFileDiff(entry: RawFileDiff): TruncatedText {
  if (isLockfile(entry.path)) {
    return {
      text: "[锁文件详细 diff 已省略；文件状态和规模保留在结构化摘要中，请结合依赖清单文件判断变更意图。]",
      truncated: true,
    };
  }
  if (isCompressedOrBinaryPath(entry.path) || isBinaryDiff(entry.diff)) {
    return {
      text: "[二进制、压缩或映射文件的详细内容已省略；文件状态和规模保留在结构化摘要中。]",
      truncated: true,
    };
  }

  let filtered = false;
  const lines = entry.diff.split("\n").map((line) => {
    const sanitized = sanitizeDiffLine(line);
    filtered ||= sanitized.filtered;
    return sanitized.text;
  });
  return {
    text: lines.join("\n").trim() || "（无可展示的文本差异）",
    truncated: filtered,
  };
}

/** 将组合 Git diff 按文件边界拆分，并与安全解析的路径列表关联。 */
export function splitTrackedDiff(
  source: string,
  files: string[],
  diff: string,
): RawFileDiff[] {
  const starts: number[] = [];
  const boundary = /^diff --git /gm;
  for (let match = boundary.exec(diff); match; match = boundary.exec(diff)) {
    starts.push(match.index);
  }

  const chunks = starts.map((start, index) =>
    diff.slice(start, starts[index + 1] ?? diff.length).trim(),
  );
  const count = Math.max(files.length, chunks.length);

  return Array.from({ length: count }, (_, index) => ({
    source,
    path: files[index] ?? `未识别文件-${index + 1}`,
    diff:
      chunks[index] ??
      "（无文本差异，可能仅包含重命名、文件模式或其他元数据变化）",
  }));
}

/** 将结构化 Git 摘要区块格式化为模型可读文本。 */
function formatSummarySection(section: ChangeSummarySection): string {
  return [
    `===== ${section.title} =====`,
    "文件状态：",
    section.nameStatus.trim() || "（无）",
    "变更规模与特殊操作：",
    section.statSummary.trim() || "（无额外统计）",
  ].join("\n");
}

/** 以水位填充方式公平分配预算，小文件未用完的额度会让给大文件。 */
function allocateFairBudgets(lengths: number[], totalBudget: number): number[] {
  const budgets = lengths.map(() => 0);
  let remaining = Math.max(0, totalBudget);
  let active = lengths.map((_, index) => index);

  while (active.length > 0 && remaining > 0) {
    const share = Math.floor(remaining / active.length);
    if (share <= 0) {
      for (const index of active.slice(0, remaining)) {
        budgets[index] = (budgets[index] ?? 0) + 1;
      }
      break;
    }

    const satisfied = active.filter(
      (index) => (lengths[index] ?? 0) - (budgets[index] ?? 0) <= share,
    );
    if (satisfied.length === 0) {
      for (const index of active) {
        budgets[index] = (budgets[index] ?? 0) + share;
        remaining -= share;
      }
      for (const index of active.slice(0, remaining)) {
        budgets[index] = (budgets[index] ?? 0) + 1;
      }
      break;
    }

    const satisfiedSet = new Set(satisfied);
    for (const index of satisfied) {
      const needed = (lengths[index] ?? 0) - (budgets[index] ?? 0);
      budgets[index] = (budgets[index] ?? 0) + needed;
      remaining -= needed;
    }
    active = active.filter((index) => !satisfiedSet.has(index));
  }

  return budgets;
}

/** 在总预算内为每个文件保留公平的详情份额，避免尾部文件整体消失。 */
function buildBudgetedFileDiffs(
  entries: RawFileDiff[],
  maxChars: number,
): TruncatedText {
  if (entries.length === 0 || maxChars <= 0) {
    return {
      text: entries.length === 0 ? "（无文件详情）" : "（文件详情预算不足，请以结构化摘要为准）",
      truncated: entries.length > 0,
    };
  }

  let filtered = false;
  const sections = entries.map((entry) => {
    const sanitized = sanitizeFileDiff(entry);
    filtered ||= sanitized.truncated;
    return [
      `===== ${entry.source} · ${formatPath(entry.path)} =====`,
      sanitized.text,
    ].join("\n");
  });
  const separatorLength = Math.max(0, sections.length - 1) * 2;
  if (separatorLength >= maxChars) {
    return {
      text: "（文件数量过多，详情预算不足；所有文件仍保留在结构化摘要中。）".slice(0, maxChars),
      truncated: true,
    };
  }
  const contentBudget = Math.max(0, maxChars - separatorLength);
  const budgets = allocateFairBudgets(
    sections.map((section) => section.length),
    contentBudget,
  );

  const rendered = sections.map((section, index) => {
    const limited = truncateTextToBudget(
      section,
      budgets[index] ?? 0,
      "\n[该文件中间 diff 已省略]\n",
    );
    filtered ||= limited.truncated;
    return limited.text;
  });

  return {
    text: rendered.join("\n\n"),
    truncated: filtered,
  };
}

/** 构建“结构化摘要 + 文件级公平详情”两层 Prompt 内容。 */
export function buildPromptChangeContent(
  summarySections: ChangeSummarySection[],
  fileDiffs: RawFileDiff[],
  maxChars: number,
): PromptChangeContent {
  const rawSummary = summarySections.map(formatSummarySection).join("\n\n");
  const targetSummaryBudget = Math.min(
    MAX_SUMMARY_CHARS,
    Math.max(MIN_SUMMARY_CHARS, Math.floor(maxChars * SUMMARY_BUDGET_RATIO)),
    maxChars,
  );
  const summary = truncateTextToBudget(
    rawSummary || "（无结构化摘要）",
    targetSummaryBudget,
    "\n[结构化摘要中间部分已省略，首尾文件仍保留]\n",
  );
  const detailBudget = Math.max(0, maxChars - summary.text.length);
  const details = buildBudgetedFileDiffs(fileDiffs, detailBudget);

  return {
    summary: summary.text,
    diff: details.text,
    truncated: summary.truncated || details.truncated,
  };
}
