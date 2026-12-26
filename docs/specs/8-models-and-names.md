# 8. Model picker and provider names

Status: draft · Priority: High · Depends on: none

## PR 7. All models of every installed provider

**Now.** `src/app.tsx` lists another provider's models only after a thread has opened a session with it. Until then it shows `default model`.

**Change**

- Opening the picker asks each installed, enabled provider that has no list yet. Its heading shows `Loading models…`. The picker can be used meanwhile.
- The last list of each provider is saved in the database's `meta` table and shows at once the next time, then is refreshed. No schema change.
- A provider that needs sign-in shows `Sign in with /connect to see its models`. One that fails shows the reason and `default model`.
- A provider has 20 seconds to answer. Closing the picker does not lose an answer.

**Source.** Use the provider's own list command when its ids are the ones its session accepts, because it makes no session. `opencode models` and `agy models` exist and answer. Check `gemini models`. Otherwise start the provider and read the list from a new session, then close it when the agent supports that. For each provider, check whether an empty session stays in its history, and write down the answer.

**Done when** a new Habi with no threads lists the models of every signed-in provider on this Mac, a pick starts a turn on that model, search works across about 110 OpenCode models, and a provider that hangs does not block the others.

## PR 8. Antigravity naming

**Facts.** Antigravity is Google's product family: a desktop app, an IDE, a CLI and an SDK. `agy` is the command of the CLI. Google is moving Gemini CLI users to it.

**Change**

- Show `Antigravity` in the picker, the sidebar, Settings and messages. Use `agy` only for the program and its commands: install, sign-in, `habi doctor`.
- Searching `agy` in the picker finds Antigravity.
- Gemini CLI's description says that Antigravity is its successor. It stays available.
- The docs page says in one sentence what `agy` is.

**Done when** no screen shows `agy` as a provider's name and the search finds it.
