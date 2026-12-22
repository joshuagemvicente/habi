import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { HabiMark } from "@/components/habi-mark";
import { appName, habiRepoUrl } from "./shared";

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <>
          <HabiMark size={20} />
          {appName}
        </>
      ),
    },
    githubUrl: habiRepoUrl,
  };
}
