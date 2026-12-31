import { type ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useEffect, useRef, useState } from "react";
import { Clickable } from "../components/Clickable";
import { useOpenUrl } from "../hooks/useOpenUrl";
import { useTheme } from "../hooks/useTheme";
import {
  changed,
  defaultSettings,
  settingDefsFor,
  settingsSections,
  withText,
  type SettingDef,
  type Settings,
} from "../core/settings";
import { glyph, textStyle } from "../theme";
import { findSource } from "../workspace/source";

// A screen only arranges components; the settings come in and go out through props.
//
// ┌ Settings ─────┐┌ Settings / General ──────── R restore defaults ┐
// │ / search      ││ Notifications                                  │
// │▶ General      ││ ╭────────────────────────────────────────────╮ │
// │ Agents        ││ │ Approval alerts                  ●━━ on    │ │
// │   Threads     ││ │ Alert when a thread … needs approval.      │ │
// └───────────────┘└────────────────────────────────────────────────┘

const sections = settingsSections.flatMap((s) => s.sections);
const DIM = textStyle.muted;

/** The settings that match the search text, or the section's settings when there is none. */
function visibleDefs(
  section: string,
  search: string,
  settings: Settings,
): SettingDef[] {
  const q = search.trim().toLowerCase();
  const all = settingDefsFor(settings);
  if (!q) return all.filter((d) => d.section === section);
  return all.filter((d) =>
    `${d.section} ${d.group} ${d.title} ${d.description}`
      .toLowerCase()
      .includes(q),
  );
}

export function SettingsScreen(props: {
  settings: Settings;
  onChange: (settings: Settings) => void;
  onOpenProvider?: (agentId: string) => void;
  onAddProvider?: () => void; // a in Providers (SPEC-providers step 8)
  onDeleteProvider?: (agentId: string) => Promise<string>; // d on an agent's row: what happened, or why it cannot
  inactive?: boolean; // a provider dialog over the screen has the keys
  providerValues?: Record<string, string>; // agent id (or an integration row's key) → its row's live status, e.g. "● signed in"
  onRescan?: () => void; // r in Integrations: looks for the CLIs and the trackers again
  onOpenTracker?: (trackerId: string) => void; // Enter on an issue tracker's row
  onDeleteTracker?: (trackerId: string) => Promise<string>; // d on it: what happened
}) {
  const theme = useTheme();
  const openUrl = useOpenUrl();
  const { settings, onChange } = props;
  const [pane, setPane] = useState<
    "sections" | "options" | "search" | "edit" // edit: typing in a text setting's field
  >("sections");
  const [section, setSection] = useState(sections[0]!);
  const [cursor, setCursor] = useState(0);
  const [search, setSearch] = useState("");
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [notice, setNotice] = useState(""); // the last d's answer, until the next key
  const scroll = useRef<ScrollBoxRenderable>(null);
  const inOptions = pane === "options" || pane === "edit";
  const defs = visibleDefs(section, search, settings);
  const row = Math.min(cursor, Math.max(0, defs.length - 1));

  useEffect(() => scroll.current?.scrollChildIntoView(`setting-${row}`), [row]);

  // A preview row gives back the same object: nothing changes, nothing is saved.
  const apply = (next: Settings) => next !== settings && onChange(next);

  /** Enter in a text setting's field: saves a valid value and leaves the field; says why not for another. */
  const submit = (def: Extract<SettingDef, { kind: "text" }>, raw: string) => {
    if (def.clean(raw) === null) return setNotice(def.invalid);
    setNotice("");
    apply(withText(settings, def, raw));
    setPane("options");
  };

  // Restore asks first: the first R (or click) arms it, the second restores, any other key disarms it.
  const restore = () => {
    if (!confirmRestore) return setConfirmRestore(true);
    setConfirmRestore(false);
    onChange({ ...defaultSettings });
  };

  useKeyboard((key) => {
    if (props.inactive) return;
    if (pane === "search") {
      // The input gets the letters; these keys leave it for the list.
      if (key.name === "tab" || key.name === "down" || key.name === "return")
        setPane("options");
      return;
    }
    // The field gets the letters and Enter; Tab leaves it without saving.
    if (pane === "edit") {
      if (key.name === "tab") (setNotice(""), setPane("options"));
      return;
    }
    setNotice("");
    if (key.name === "r" && key.shift) return restore();
    setConfirmRestore(false);
    if (key.name === "a" && section === "Providers" && !search)
      return props.onAddProvider?.();
    if (key.name === "r" && section === "Integrations" && !search)
      return props.onRescan?.();
    if (key.name === "/") return setPane("search");
    if (key.name === "tab")
      return setPane((p) => (p === "sections" ? "options" : "sections"));
    const step =
      key.name === "down" || key.name === "j"
        ? 1
        : key.name === "up" || key.name === "k"
          ? -1
          : 0;
    if (pane === "sections") {
      const next = sections.indexOf(section) + step;
      if (step && next >= 0 && next < sections.length) {
        setSection(sections[next]!);
        setSearch("");
        setCursor(0);
      }
      if (key.name === "return" || key.name === "right") setPane("options");
      return;
    }
    if (step)
      return setCursor(Math.min(defs.length - 1, Math.max(0, row + step)));
    const def = defs[row];
    if (!def) return;
    if (key.name === "d" && def.key.startsWith("provider-"))
      return void props
        .onDeleteProvider?.(def.key.slice("provider-".length))
        .then(setNotice);
    if (def.key.startsWith("tracker-")) {
      const id = def.key.slice("tracker-".length);
      if (key.name === "return") return props.onOpenTracker?.(id);
      if (key.name === "d")
        return void props.onDeleteTracker?.(id).then(setNotice);
    }
    // Enter on an agent's row opens its sign-in dialog (SPEC-providers step 5).
    if (
      key.name === "return" &&
      def.kind === "info" &&
      def.key.startsWith("provider-")
    )
      return props.onOpenProvider?.(def.key.slice("provider-".length));
    if (key.name === "o" && def.key.startsWith("source-"))
      return openUrl(findSource(def.key.slice("source-".length))!.cli.docsUrl);
    if (def.kind === "text")
      return key.name === "return"
        ? setPane("edit")
        : key.name === "left" || key.name === "h"
          ? setPane("sections")
          : undefined;
    if (key.name === "space" || key.name === "return")
      return apply(changed(settings, def));
    if (def.kind === "choice" && (key.name === "left" || key.name === "right"))
      apply(changed(settings, def, key.name === "left" ? -1 : 1));
    else if (key.name === "left" || key.name === "h") setPane("sections");
  });

  const title = search.trim()
    ? `Settings / Search "${search.trim()}"`
    : `Settings / ${section}`;
  const groups = [
    ...new Set(
      defs.map((d) => `${search.trim() ? `${d.section} › ` : ""}${d.group}`),
    ),
  ];

  return (
    <box flexDirection="column" flexGrow={1}>
      <box flexDirection="row" flexGrow={1}>
        <box
          width={28}
          flexShrink={0}
          flexDirection="column"
          border={["right"]}
          borderStyle={!inOptions ? "heavy" : "single"}
          borderColor={!inOptions ? theme.border.focused : theme.border.default}
          onMouseDown={() => setPane("sections")}
        >
          <box
            flexDirection="row"
            flexShrink={0}
            paddingLeft={1}
            paddingRight={1}
            border={["bottom"]}
            borderStyle={!inOptions ? "heavy" : "single"}
            borderColor={
              !inOptions ? theme.border.focused : theme.border.default
            }
          >
            <text
              fg={!inOptions ? theme.text.accent : theme.text.primary}
              attributes={textStyle.heading}
            >
              {!inOptions ? `${glyph.focus} Settings` : "Settings"}
            </text>
          </box>
          <box
            flexDirection="column"
            flexGrow={1}
            paddingLeft={1}
            paddingRight={1}
            paddingTop={1}
          >
            <box flexDirection="row" flexShrink={0} marginBottom={1}>
              <text attributes={DIM}>/ </text>
              <input
                flexGrow={1}
                value={search}
                placeholder="search"
                focused={pane === "search" && !props.inactive}
                onInput={(value) => (setSearch(value), setCursor(0))}
              />
            </box>
            {settingsSections.map((s) => (
              <box
                key={s.header ?? "top"}
                flexDirection="column"
                flexShrink={0}
                marginTop={s.header ? 1 : 0}
              >
                {s.header && <text attributes={DIM}>{s.header}</text>}
                {s.sections.map((name) => {
                  const on = name === section && !search.trim();
                  return (
                    <Clickable
                      key={name}
                      flexShrink={0}
                      backgroundColor={
                        on
                          ? pane === "sections"
                            ? theme.bg.overlay
                            : theme.bg.surface
                          : undefined
                      }
                      onClick={() => (
                        setSection(name),
                        setSearch(""),
                        setCursor(0),
                        setPane("options")
                      )}
                    >
                      <text
                        fg={on ? theme.text.accent : undefined}
                      >{`${on ? glyph.cursor : " "} ${name}`}</text>
                    </Clickable>
                  );
                })}
              </box>
            ))}
          </box>
        </box>
        <box
          flexDirection="column"
          flexGrow={1}
          onMouseDown={() => setPane("options")}
        >
          <box
            flexDirection="row"
            flexShrink={0}
            paddingLeft={1}
            paddingRight={1}
            border={["bottom"]}
            borderStyle={inOptions ? "heavy" : "single"}
            borderColor={
              inOptions ? theme.border.focused : theme.border.default
            }
          >
            <text
              fg={inOptions ? theme.text.accent : theme.text.primary}
              attributes={textStyle.heading}
              flexGrow={1}
            >
              {inOptions ? `${glyph.focus} ${title}` : title}
            </text>
            <Clickable flexShrink={0} onClick={restore}>
              <text
                fg={confirmRestore ? theme.status.warning : undefined}
                attributes={confirmRestore ? 0 : DIM}
              >
                {confirmRestore
                  ? "Press R again to restore defaults"
                  : "R restore defaults"}
              </text>
            </Clickable>
            <text flexShrink={0} attributes={DIM}>
              {" "}
              · Esc close
            </text>
          </box>
          <box
            flexDirection="column"
            flexGrow={1}
            paddingLeft={1}
            paddingRight={1}
          >
            {section === "Providers" && !search.trim() && (
              <text flexShrink={0} attributes={DIM}>
                {" In a thread, use /model to switch agents."}
              </text>
            )}
            <scrollbox ref={scroll} flexGrow={1}>
              {defs.length === 0 && (
                <text attributes={DIM}>No setting matches.</text>
              )}
              {groups.map((group) => (
                <box
                  key={group}
                  flexDirection="column"
                  flexShrink={0}
                  marginTop={1}
                >
                  <text
                    fg={theme.text.accent}
                    attributes={textStyle.heading}
                    paddingLeft={1}
                  >
                    {group}
                  </text>
                  <box
                    border
                    borderStyle="rounded"
                    borderColor={theme.border.default}
                    flexDirection="column"
                    flexShrink={0}
                  >
                    {defs.map((def, i) => {
                      if (
                        `${search.trim() ? `${def.section} › ` : ""}${def.group}` !==
                        group
                      )
                        return null;
                      const on = i === row;
                      return (
                        <Clickable
                          key={def.key}
                          id={`setting-${i}`}
                          flexDirection="row"
                          flexShrink={0}
                          paddingLeft={1}
                          paddingRight={1}
                          backgroundColor={
                            on
                              ? inOptions
                                ? theme.bg.overlay
                                : theme.bg.surface
                              : undefined
                          }
                          onClick={() => (
                            setCursor(i),
                            setPane(def.kind === "text" ? "edit" : "options"),
                            apply(changed(settings, def))
                          )}
                        >
                          <box
                            flexDirection="column"
                            flexGrow={1}
                            flexShrink={1}
                          >
                            <text fg={on ? theme.text.accent : undefined}>
                              {def.title}
                            </text>
                            <text attributes={DIM}>
                              {/* A provider's prerequisites only on its own row, so the page stays short. */}
                              {def.key.startsWith("source-") && !on
                                ? def.description.split("\n")[0]
                                : def.description}
                            </text>
                          </box>
                          <Control
                            def={def}
                            settings={settings}
                            editing={on && pane === "edit" && !props.inactive}
                            onSubmit={submit}
                            value={
                              props.providerValues?.[
                                def.key.replace(/^provider-/, "")
                              ]
                            }
                          />
                        </Clickable>
                      );
                    })}
                  </box>
                </box>
              ))}
            </scrollbox>
          </box>
        </box>
      </box>
      <box
        height={1}
        flexShrink={0}
        backgroundColor={theme.bg.surface}
        paddingLeft={1}
        paddingRight={1}
      >
        {notice ? (
          <text fg={theme.status.warning}>{notice}</text>
        ) : (
          <text wrapMode="none" truncate>
            <span fg={theme.text.accent} attributes={textStyle.heading}>
              habi
            </span>
            <span attributes={DIM}>
              {pane === "edit"
                ? " │ Enter save · Tab cancel · Esc close"
                : section === "Providers"
                  ? " │ Tab pane · ↑↓ move · Enter sign in / install · a add provider · d delete · / search · Esc close"
                  : section === "Integrations"
                    ? defs[row]?.key.startsWith("tracker-")
                      ? " │ Tab pane · ↑↓ move · Enter set up · d disconnect · r check again · / search · Esc close"
                      : " │ Tab pane · ↑↓ move · Enter on/off · o open docs · r check again · / search · Esc close"
                    : " │ Tab pane · ↑↓ move · ←→ change · Space toggle · Enter edit text · / search · R restore · Esc close"}
            </span>
          </text>
        )}
      </box>
    </box>
  );
}

/** The value on the right of a setting: a switch, or the chosen option between arrows. */
function Control(props: {
  def: SettingDef;
  settings: Settings;
  value?: string;
  editing?: boolean;
  onSubmit?: (def: Extract<SettingDef, { kind: "text" }>, raw: string) => void;
}) {
  const theme = useTheme();
  const { def, settings } = props;
  if (def.kind === "text") {
    const value = settings[def.key];
    if (!props.editing)
      return (
        <text flexShrink={0} attributes={value ? 0 : DIM}>
          {value || def.placeholder}
        </text>
      );
    return (
      <box
        flexShrink={0}
        width={Math.max(24, value.length + 4)}
        backgroundColor={theme.bg.surface}
      >
        <input
          flexGrow={1}
          value={value}
          placeholder={def.placeholder}
          focused
          // The input's own value: a paste then Enter can arrive before the next render.
          onSubmit={(raw) => props.onSubmit?.(def, `${raw}`)}
        />
      </box>
    );
  }
  if (def.kind === "info")
    return (
      <text flexShrink={0} attributes={DIM}>
        {props.value ?? def.value}
      </text>
    );
  if (def.kind === "switch") {
    const value = settings[def.key];
    return value ? (
      <text flexShrink={0} fg={theme.text.accent}>
        {"●━━ on "}
      </text>
    ) : (
      <text flexShrink={0} attributes={DIM}>
        {"━━○ off"}
      </text>
    );
  }
  const label =
    def.options.find((o) => o.value === settings[def.key])?.label ?? "?";
  return <text flexShrink={0}>{`‹ ${label} ›`}</text>;
}
