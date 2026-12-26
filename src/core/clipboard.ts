/** Puts the text in the macOS clipboard. Null on other systems, and over SSH, where it is not the user's clipboard. */
export function systemCopy(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform,
): ((text: string, pasteboard?: string) => Promise<boolean>) | null {
  if (platform !== "darwin" || env.SSH_CONNECTION || env.SSH_TTY) return null;
  return async (text, pasteboard = "general") => {
    try {
      const run = Bun.spawn(["/usr/bin/pbcopy", "-pboard", pasteboard], {
        stdin: new Blob([text]),
        stdout: "ignore",
        stderr: "ignore",
        env: { ...env, LC_ALL: "en_US.UTF-8" }, // without a UTF-8 locale, pbcopy garbles non-ASCII text
      });
      return (await run.exited) === 0;
    } catch {
      return false;
    }
  };
}
