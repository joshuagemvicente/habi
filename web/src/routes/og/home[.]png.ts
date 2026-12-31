import { createFileRoute } from "@tanstack/react-router";
import { ogImage } from "@/lib/og";
import { siteTagline } from "@/lib/shared";

export const Route = createFileRoute("/og/home.png")({
  server: {
    handlers: {
      GET: () =>
        ogImage(
          siteTagline,
          // Shorter than siteDescription: the card has room for three lines.
          "Run Claude Code, Codex, OpenCode, and other agents in threads, with approvals and delegation in one terminal.",
        ),
    },
  },
});
