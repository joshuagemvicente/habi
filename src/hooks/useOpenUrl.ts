import { createContext, useContext } from "react";

/** Opens a link in the browser (sign-in pages, links in replies). Tests pass their own. */
export const openInBrowser = (url: string) =>
  void Bun.spawn(
    [
      process.platform === "darwin"
        ? "open"
        : process.platform === "win32"
          ? "explorer"
          : "xdg-open",
      url,
    ],
    { stdout: "ignore", stderr: "ignore" },
  );

export const OpenUrlContext =
  createContext<(url: string) => void>(openInBrowser);
export const useOpenUrl = () => useContext(OpenUrlContext);

/** Only web and file links open, never a command (SPEC-phase2 step 24). */
export const openable = (url: string) => /^(https?|file):/i.test(url);
