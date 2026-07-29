import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import type {
  CommitReviewAction,
  GeneratedCommitMessage,
  GitChangeContext,
} from "../types.ts";

const COMMIT_OPTION = "Commit Changes";
const REGENERATE_OPTION = "Regenerate";
const CANCEL_OPTION = "Cancel";

/** 显示生成结果，并让用户选择提交、重新生成或取消。 */
export async function showCommitReviewDialog(
  generated: GeneratedCommitMessage,
  context: GitChangeContext,
  ctx: ExtensionCommandContext,
): Promise<CommitReviewAction> {
  const sourceLabel = context.resolvedSource === "staged" ? "Staged changes" : "All changes";
  const title = [
    `Generated Commit · ${sourceLabel} · ${generated.modelLabel}`,
    "",
    generated.message,
    "",
    "Choose the next action:",
  ].join("\n");

  const selected = await ctx.ui.select(title, [
    COMMIT_OPTION,
    REGENERATE_OPTION,
    CANCEL_OPTION,
  ]);

  if (selected === COMMIT_OPTION) {
    return "commit";
  }
  if (selected === REGENERATE_OPTION) {
    return "regenerate";
  }
  return "cancel";
}
