import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { runCommitFlow } from "../workflows/commit-flow.ts";

/** 把未知错误转换为稳定的用户提示。 */
function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 注册带会话内互斥保护的 /git-commit 命令。 */
export function registerGitCommitCommand(pi: ExtensionAPI): void {
  let running = false;

  pi.registerCommand("git-commit", {
    description: "Generate, review, and commit the current Git changes",

    /** 执行 /git-commit 命令。 */
    handler: async (args, ctx) => {
      if (!ctx.hasUI) {
        console.error("[pi-ai-git-commit] /git-commit requires interactive TUI or RPC mode.");
        return;
      }
      if (running) {
        ctx.ui.notify("A /git-commit workflow is already running.", "warning");
        return;
      }

      running = true;
      try {
        await ctx.waitForIdle();
        await runCommitFlow(pi, ctx, args.trim());
      } catch (error) {
        ctx.ui.setStatus("pi-ai-git-commit", undefined);
        ctx.ui.notify(getErrorMessage(error), "error");
      } finally {
        running = false;
      }
    },
  });
}
