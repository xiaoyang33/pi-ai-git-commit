import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { loadCommitConfig } from "../config/load-config.ts";
import { collectGitChanges } from "../git/collect-changes.ts";
import { createGitCommit } from "../git/commit.ts";
import { GitClient } from "../git/git-client.ts";
import { buildCommitPrompt } from "../prompt/build-prompt.ts";
import { generateWithWorkingState } from "../ui/generation-loader.ts";
import { showCommitReviewDialog } from "../ui/review-dialog.ts";

const STATUS_KEY = "pi-ai-git-commit";

/** 设置扩展状态栏文本。 */
function setStatus(ctx: ExtensionCommandContext, message: string | undefined): void {
  ctx.ui.setStatus(STATUS_KEY, message);
}

/** 执行生成、审阅、重新生成和最终提交的完整工作流。 */
export async function runCommitFlow(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  instruction: string,
): Promise<void> {
  const config = await loadCommitConfig(ctx.cwd);
  const git = new GitClient(pi);
  let previousMessage: string | undefined;

  for (;;) {
    setStatus(ctx, previousMessage ? "Regenerating commit…" : "Generating commit…");
    let context;
    let generated;
    try {
      context = await collectGitChanges(git, ctx.cwd, config.changeSource, config.maxDiffChars);
      const prompt = buildCommitPrompt(context, {
        language: config.language,
        instruction,
        previousMessage,
      });
      generated = await generateWithWorkingState(
        config,
        prompt,
        ctx,
        previousMessage !== undefined,
      );
    } finally {
      setStatus(ctx, undefined);
    }

    const review = await showCommitReviewDialog(generated, context, ctx);
    if (review.action === "cancel") {
      ctx.ui.notify(
        "Cancelled. The Git staging area was not modified and no commit was created.",
        "info",
      );
      return;
    }
    if (review.action === "regenerate") {
      // 使用审阅后的消息（可能已被手动编辑），让重新生成能感知用户的修改意图。
      previousMessage = review.message;
      continue;
    }

    setStatus(ctx, "Creating Git commit…");
    try {
      const result = await createGitCommit(git, context, review.message);
      ctx.ui.notify(`Commit created ${result.hash}\n${review.message}`, "info");
      return;
    } finally {
      setStatus(ctx, undefined);
    }
  }
}
