import { createFileRoute } from "@tanstack/react-router";
import { source } from "@/lib/source";
import { ogImage } from "@/lib/og";

export const Route = createFileRoute("/og/docs/$")({
  server: {
    handlers: {
      GET: ({ params }) => {
        const slugs = (params._splat?.split("/") ?? [])
          .filter((v) => v.length > 0)
          .slice(0, -1);
        const page = source.getPage(slugs);
        if (!page) return new Response(undefined, { status: 404 });

        return ogImage(page.data.title, page.data.description);
      },
    },
  },
});
