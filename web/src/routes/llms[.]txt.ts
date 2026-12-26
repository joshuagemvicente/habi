import { createFileRoute } from "@tanstack/react-router";
import { serveLlmsTxt } from "@/lib/seo";

export const Route = createFileRoute("/llms.txt")({
  server: {
    handlers: {
      GET: async ({ request }) => serveLlmsTxt(new URL(request.url).pathname),
    },
  },
});
