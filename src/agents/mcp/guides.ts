// The guides get_context serves. They are the skill's own reference files, so an installed copy and the running habi
// can differ in version, but never in source.
import app from "../../../skills/habi/references/app.md" with { type: "text" };
import errors from "../../../skills/habi/references/errors.md" with { type: "text" };
import review from "../../../skills/habi/references/review.md" with { type: "text" };
import tasks from "../../../skills/habi/references/tasks.md" with { type: "text" };
import workspaces from "../../../skills/habi/references/workspaces.md" with { type: "text" };

export const guides = { tasks, review, workspaces, errors, app };
export type GuideName = keyof typeof guides;
export const guideNames = Object.keys(guides) as GuideName[];
export const isGuide = (name: string): name is GuideName =>
  Object.hasOwn(guides, name);
