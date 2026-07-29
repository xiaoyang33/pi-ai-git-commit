import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { registerGitCommitCommand } from "./commands/git-commit-command.ts";

/** Pi AI Commit 扩展入口。 */
export default function aiCommitExtension(pi: ExtensionAPI): void {
  registerGitCommitCommand(pi);
}
