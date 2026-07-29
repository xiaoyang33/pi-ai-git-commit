import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export interface GitRunOptions {
  cwd?: string;
  signal?: AbortSignal;
  timeout?: number;
  acceptedExitCodes?: readonly number[];
}

export interface GitRunResult {
  stdout: string;
  stderr: string;
  code: number;
  killed: boolean;
}

/** 生成适合展示给用户的 Git 错误详情。 */
function formatGitError(result: GitRunResult): string {
  return result.stderr.trim() || result.stdout.trim() || `exit code ${result.code}`;
}

/** 通过 Pi 的参数化执行接口调用 Git。 */
export class GitClient {
  private readonly pi: Pick<ExtensionAPI, "exec">;

  /** 保存扩展 API，确保所有 Git 命令都通过 pi.exec 执行。 */
  constructor(pi: Pick<ExtensionAPI, "exec">) {
    this.pi = pi;
  }

  /** 执行 Git 子命令，并校验允许的退出码。 */
  async run(
    args: string[],
    options: GitRunOptions = {},
  ): Promise<GitRunResult> {
    const result = await this.pi.exec("git", args, {
      cwd: options.cwd,
      signal: options.signal,
      timeout: options.timeout ?? 15_000,
    });
    const acceptedExitCodes = options.acceptedExitCodes ?? [0];

    if (result.killed) {
      throw new Error(`Git command git ${args[0] ?? ""} was cancelled or timed out.`);
    }
    if (!acceptedExitCodes.includes(result.code)) {
      throw new Error(
        `Git command git ${args[0] ?? ""} failed: ${formatGitError(result)}`,
      );
    }

    return result;
  }
}
