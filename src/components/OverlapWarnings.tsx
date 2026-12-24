import { useGlyphs, useTheme } from "../hooks/useTheme";
import { shortenMiddle } from "../state/transcript";
import type { OverlapSummary, Thread } from "../state/types";

/** Above the composer: files of this checkout that another thread changed too. It only tells; nothing is stopped. */
export function OverlapWarnings(props: {
  overlaps?: OverlapSummary;
  threads: Thread[]; // for the name of the one that changed a file
  width: number;
}) {
  const theme = useTheme();
  const g = useGlyphs();
  if (!props.overlaps?.rows.length) return null;
  const { rows, moreFiles } = props.overlaps;
  const room = props.width - 4; // the padding
  return (
    <box flexDirection="column" flexShrink={0} paddingLeft={2} paddingRight={2}>
      {rows.map(({ path, threadId, branch }, i) => {
        const title = props.threads.find((t) => t.id === threadId)?.title;
        const by = title ? `"${shortenMiddle(title, 24)}"` : "another thread";
        const [before, after] =
          branch !== undefined
            ? [
                `Other worktree (${shortenMiddle(branch, 24)}): `,
                " also changed",
              ]
            : ["Shared checkout: ", ` changed by ${by}`];
        const left = room - 2 - before.length - after.length;
        // A name can hold a line break.
        const name = path.replace(/[\x00-\x1f\x7f-\x9f]/g, "?");
        return (
          <text
            key={i}
            fg={theme.status.warning}
            wrapMode="none"
            truncate
          >{`${g.warning} ${before}${shortenMiddle(name, Math.max(12, left))}${after}`}</text>
        );
      })}
      {moreFiles > 0 && (
        <text fg={theme.text.muted}>
          {`  +${moreFiles} more file${moreFiles === 1 ? "" : "s"}`}
        </text>
      )}
    </box>
  );
}
