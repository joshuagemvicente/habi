import { useState } from "react";
import type { ServiceClient } from "../core/service-client";
import { textStyle } from "../theme";
import { shortRef } from "../workspace/context";
import { branchOf, freshness, shortPath } from "../workspace/launch";
import type { Ref } from "../workspace/refs";
import type { Discovery } from "../workspace/requests";
import { PickList, Row, TextField, useRoom, type PickRow } from "./Form";

/** The branches of a repository, local ones first and each remote's cached ones apart; as a base also HEAD, a tag or a commit. */
export function RefPicker(props: {
  found: Discovery;
  branches: boolean; // a branch to use, not a base
  localOnly?: boolean;
  current?: string;
  active: boolean;
  workspace: ServiceClient["workspace"];
  onBase?: (base: { ref: string; commit: string }) => void;
  onBranch?: (branch: Ref) => void;
  onError: (error: string) => void;
}) {
  const { found, branches } = props;
  const refs = found.refs.refs.filter((r) => !props.localOnly || !r.remote);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(props.current);
  const room = useRoom(5);
  const head = found.checkouts.find((c) => c.root === found.root);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const rows: PickRow[] = [
    ...(!branches && head?.head
      ? [
          {
            id: "HEAD",
            label: "Current HEAD",
            note: `${branchOf(head)} · ${head.head.slice(0, 7)}`,
          },
        ]
      : []),
    // Git gives the newest first; that order stays within a group.
    ...refs
      .toSorted((a, b) => (a.remote ?? "").localeCompare(b.remote ?? ""))
      .map((r) => {
        const where = found.checkouts.find((c) => c.branch === r.ref);
        return {
          id: r.ref,
          label: shortRef(r.ref),
          note: `${r.commit.slice(0, 7)}${branches && where ? ` · checked out at ${shortPath(where.root)}` : ""}`,
          group: r.remote
            ? `Remote ${r.remote}, cached · ${freshness(found, r.remote)}`
            : "Local branches",
        };
      }),
  ].filter((r) => words.every((w) => r.label.toLowerCase().includes(w)));
  // A tag or a commit has no row of its own: the service says what the text means.
  if (!branches && query.trim() && !rows.some((r) => r.label === query.trim()))
    rows.push({
      id: "typed",
      label: `Tag or commit "${query.trim()}"`,
      note: "exact name or id",
    });
  const row = rows.find((r) => r.id === at) ?? rows[0];
  return (
    <>
      <Row label={branches ? "Branch" : "Base"}>
        <TextField
          value={query}
          placeholder={
            branches
              ? "Filter branches"
              : "Filter branches, or type a tag or commit"
          }
          focused={props.active}
          onFocus={() => {}}
          onChange={(v) => (setQuery(v), setAt(undefined))}
          onEnter={() => {}}
        />
      </Row>
      <box height={1} flexShrink={0} />
      <PickList
        rows={rows}
        at={row?.id}
        room={room - 1}
        focused={props.active}
        empty="Nothing matches. Fetch a remote, or choose another."
        onMove={setAt}
        onPick={async (r) => {
          const ref = refs.find((x) => x.ref === r.id);
          if (ref)
            return branches ? props.onBranch?.(ref) : props.onBase?.(ref);
          if (r.id === "HEAD")
            return props.onBase?.({ ref: "HEAD", commit: head!.head! });
          const answer = await props.workspace({
            type: "workspace-base",
            path: found.path,
            base: query,
          });
          if (answer.base) props.onBase?.(answer.base);
          else props.onError(answer.error ?? "This is not known here.");
        }}
      />
      {row && row.id !== "HEAD" && row.id !== "typed" && (
        <text marginTop={1} flexShrink={0} attributes={textStyle.muted}>
          {row.id}
        </text>
      )}
    </>
  );
}
