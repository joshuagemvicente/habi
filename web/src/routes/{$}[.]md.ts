import { createFileRoute } from "@tanstack/react-router";
import { serveDocsMarkdown } from "@/lib/seo";

export const Route = createFileRoute("/{$}.md")({
  server: {
    handlers: {
      GET: async ({ request }) =>
        serveDocsMarkdown(new URL(request.url).pathname),
    },
  },
});
