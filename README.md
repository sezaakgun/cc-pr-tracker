# cc-pr-tracker

Watch GitHub pull requests and GitLab merge requests without leaving your Claude Code session.

Paste a PR URL, or let Claude open one, and it gets one line above the prompt: merge state, review decision and required checks, refreshed every minute by default. When a check flips or the merge state moves you get a toast, a one-second flash and a sound, and Claude gets a note with the failing check's log link. You keep working; the PR tells you when it needs you.

Claude can also ask for a PR's status itself, the list survives restarts, and `/config` controls what alerts, which checks count, and how often PRs are polled. Where no line can be drawn (claude.ai/code on the web, the Claude mobile app), `/prs` prints the PRs and every alert is a line in the transcript.

![Pasting three PR URLs; each becomes a line above the prompt, hovering one shows its buttons, then the details panel opens for it and copy URL copies its link](docs/demo.gif)

![Five watched PRs above the prompt: clean and approved, checks still running, a failing required check, a muted one, and a merged one struck through](docs/overview.png)

One PR is always one line; hovering it shows its buttons and the details panel names the checks. [Reading the line](#reading-the-line) explains each part.

The plugin is a [Claude Code mod](https://code.claude.com/docs/en/plugins/mods/overview): a plugin whose TypeScript hooks run inside Claude Code's own process, instead of shell-command hooks. Mods are on by default from Claude Code 2.1.287.

## Requirements

- Claude Code 2.1.289 or later for everything (`claude --version`; mods load by default from 2.1.287). Older builds still watch and alert, but keep the list in memory only, send Claude no note and cannot copy. Before 2.1.287, function hooks were in early access and load only with `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1` set; 2.1.287 and later ignore that variable, so remove it if you set it.
- [GitHub CLI](https://cli.github.com) (`gh`), logged in with access to the GitHub repos you watch (`gh auth status`). In a claude.ai/code cloud session `gh` comes set up for the repos the session was given, and since that session refuses GraphQL, polls go over the REST API there (see [How it works](#how-it-works)). With several `gh` accounts on github.com, each PR keeps polling as the account that was active when it was first watched, so `gh auth switch` afterwards does not break it (see [Several gh accounts](#several-gh-accounts)).
- Optional: [GitLab CLI](https://gitlab.com/gitlab-org/cli) (`glab`), logged in with access to the GitLab projects you watch (`glab auth status`), for watching GitLab merge requests on `gitlab.com` or self-hosted GitLab instances.
- Optional: macOS for sounds (`afplay` with the system sounds) and `open`. On Linux, `xdg-open` is tried when `open` is absent, and there is no sound.
- Optional: [cmux](https://cmux.com) for pane flashes and workspace notifications. Outside cmux an alert is the toast, the strip, the sound and the note to Claude.

## Quick start

1. Install from GitHub. The repo is its own marketplace:

   ```sh
   claude plugin marketplace add sezaakgun/cc-pr-tracker
   claude plugin install cc-pr-tracker@cc-pr-tracker
   ```

2. Start `claude`, paste a PR URL as the whole prompt and press Enter. No model turn runs; Claude Code shows `Prompt dropped by a hook: watching owner/repo#N`. Several URLs at once, separated by spaces or newlines, are all watched.

   ![Pasting a PR URL starts watching it](docs/watch.png)

3. The line appears above the prompt and fills in within a few seconds.

4. Paste the same URL again to stop watching. Run `/plugin` to confirm the mod loaded: a dim line under the tabs reads `N mods active · cc-pr-tracker`.

If the line shows `gh failed: …` instead, see [Troubleshooting](#troubleshooting).

To try it without installing, or to hack on it, clone and load it for one session:

```sh
git clone https://github.com/sezaakgun/cc-pr-tracker
cd cc-pr-tracker
claude --plugin-dir .
```

The repo's own `.claude/settings.json` still sets `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1` for builds before 2.1.287; newer ones ignore it.

## Use

On Claude Code 2.1.289 or later the list comes back when you resume a session, Claude is told about changes, and the copy buttons work. Older builds watch and alert as before, in memory only.

- **Watch a PR**: paste its URL as the whole prompt, several at once if you like. Or mention URLs in a normal prompt: the prompt runs as usual and the PRs are watched too.
- **Watch a PR or MR Claude creates or talks about**: nothing to do. Any open PR or MR whose URL appears in Claude's answer is watched, and so is the URL `gh pr create` or `glab mr create` prints. So is an open PR Claude names in `gh pr view`, `diff`, `checks`, `review` or `merge`, or an open MR named in `glab mr view`, `diff`, `status`, `approve`, `merge`, `checkout`, `note`, `revoke` or `update`, by number, URL or branch. This covers commands run through the Bash tool, the PowerShell tool and scripts. Subagent answers and commands are not scanned.
- **Use the line's buttons**: hover a line and five buttons appear at its end: `open`, `copy`, `mute` (or `unmute`), `details` and `×`. They need a terminal that reports the mouse.

  ![Hovering a PR's line shows its open, copy, mute, details and × buttons](docs/hover.png)

- **Open a PR**: hover the line and press `open`, or turn on **Link PR labels** in `/config` to Cmd+click its `repo#number` (needs a terminal that renders hyperlinks).
- **Copy a PR's URL**: hover the line and press `copy`, or press `copy URL` in the details panel. Over SSH the terminal's clipboard is reached through OSC 52.
- **Ask Claude about a PR**: Claude has a `pr_status` tool for the PRs you watch. It polls them when called and answers with the state, merge state, review decision, every required check with its log link and any failing optional check (every optional one with **Count all checks** on), so "why is my PR red?" needs no `gh` call. Claude passes a URL or `owner/repo#number` for one PR, or nothing for all of them; a PR that is not watched gets the list of those that are.

  ![Asking why a PR is red: Claude calls pr_status and names the failing check with its log link](docs/pr-status.png)

- **See every check**: hover the line and press `details`. A side panel shows the title, the state, merge state and review, four buttons (`open in browser`, `copy URL`, `stop watching`, `close`), then every required check and every failing optional one (every optional one with **Count all checks** on), linked to its run when the run has an https link. Its last line counts the optional checks and says when the PR was last polled. Esc or `close` closes the panel and the PR stays watched.

  ![The details panel open beside the session: title, state, the open in browser, copy URL and stop watching buttons, and every required check with the failing one marked](docs/details.png)

- **Silence a PR**: hover the line and press `mute`. The line keeps updating but that PR no longer toasts, flashes, plays a sound, notifies cmux or tells Claude; the line ends in `· muted`. Press `unmute` to turn alerts back on.
- **Silence every PR**: open `/config` and turn on **Mute all PR alerts**. It applies at once, is saved across sessions, and every line ends in `· muted` while it is on. Turn it off to get alerts back; PRs you muted one by one stay muted.
- **Stop watching**: hover the line and press `×`, or paste the same URL again as the whole prompt. A paste of several URLs toggles each one; a URL inside a normal prompt never stops anything.
- **Clear the merged and closed PRs**: run `/pr-clear`, or hover a struck-through line and press `clear done (N)`. Every merged or closed line goes at once; open PRs stay.
- **Print the PRs in the transcript**: run `/prs`. Each PR gets its line, its URL and every required check that is not passing, with its log link; failing optional checks are listed too. `/prs <PR URL>…` starts or stops watching those PRs first, like a paste. It polls before it answers and runs even while Claude is working.

Several PRs stack, one line each, in the order you added them.

### On the web and on your phone

The line above the prompt is drawn by the terminal and the Claude Code desktop app only. When a session is followed from claude.ai/code in a browser or from the Claude mobile app, and no surface the session draws on has drawn the line, the PRs come to the transcript instead:

- each PR's first status is a transcript line, for example `cc-pr-tracker: repo#7 · blocked · review required · ✓1 ✗1 · Fix it`
- every alert is a transcript line too, with each newly failing required check's log link
- the status line under the prompt sums them up, for example `PRs: repo#7 blocked ✗1 · repo#8 clean`
- `/prs` prints the full list whenever you want it

![/prs listing the watched PRs with each failing or pending check's log link, a later alert as a transcript line, and the PRs summed up in the status line. Shown in a terminal with Show PRs in the transcript set to always; on the web the line above the prompt is not drawn](docs/web.png)

The toast and the note to Claude work as everywhere else. **Show PRs in the transcript** in `/config` turns this on everywhere (`always`) or off (`never`).

The list is kept with the session. Resuming it (`claude --resume`, `--continue`) watches the same PRs again, minus any merged or closed since; a new session starts empty. Set **Remember watched PRs** to `this project` to have every new session in the directory pick the list up instead. `/clear` drops the PRs Claude brought in and keeps the ones you pasted.

## Reading the line

- **Label**: `repo#number`, then `draft`, `merged` or `closed` when the PR is not simply open. A merged or closed PR keeps its line until you stop it, shortened to its label, its state in magenta (merged) or gray (closed) and its title, all struck through. With **Stop watching merged or closed PRs** on, the line goes away instead, at once or after **Stop watching after** minutes. **Keep at most N merged or closed PRs** keeps only the newest N. `/pr-clear` drops every done line.
- **Merge state** is GitHub's own value, lowercased. Green (`clean`, `has_hooks`) means mergeable now. Yellow (`behind`, `unstable`) means update the branch or an optional check failed. Red (`blocked`, `dirty`) means a required check or review is missing, or there are conflicts. Gray (`draft`, `unknown`) needs no action; `unknown` usually resolves on the next poll.
- **Review decision** is `approved` in green, `changes requested` in red, `review required` in yellow, or `no review` in gray when the repo has no review rules.
- **Checks** count only the required ones: `✓N` passed, `✗N` failed or cancelled, `●N` pending. Skipped checks are not counted and show as `○` only in the details panel. Failing optional checks are summarised as `(+N optional ✗)` and listed there too. With **Count all checks** on, the counts cover every check, so there is no optional summary, and the details panel lists every optional check.
- **`· refresh failed`** in red means the last poll errored and the line shows the previous values.
- **`· muted`**, dimmed, means the PR does not alert, because you muted it or **Mute all PR alerts** is on.
- **Title** comes last, so it is what a narrow terminal cuts.

## Alerts

Every poll is compared with the previous one. A required check changing bucket (for example `pending → fail`, or a new check appearing) or the merge state moving (for example `blocked → clean`) triggers the list below. With **Count all checks** on, optional checks count too; with **Alert on review changes** on, so does the review decision moving (for example `review required → approved`).

- a toast in the session, for example `my-service#42 lint: pending → fail`
- a one-second white strip above the prompt reading `● PR checks changed`
- a sound on macOS: Basso when a required check just failed, Glass for any other change, including a cancelled check
- inside cmux: a flash of the session's own pane and a notification that marks its workspace unread, so the change reaches you from another workspace
- a note in the conversation that you do not see but Claude reads on its next turn, marked as an automated notice with GitHub's text quoted, for example `[cc-pr-tracker: automated status notice, …] org/my-service#42 (…) changed: "lint: pending → fail". Newly failing required checks: "lint" https://…`

![A failing check: the white strip above the prompt reads ● PR checks changed and the toast names the check and its change](docs/alert.png)

**Alert on**, **Alert sound**, **Flash strip** and **Tell Claude about changes** in `/config` (see Settings) narrow this. A muted PR gets none of these, the note included. Two things never alert: the first load of a PR, and a move into or out of GitHub's temporary `unknown` merge state.

## Settings

Open `/config`; the rows are under cc-pr-tracker. Each also takes `/config cc-pr-tracker.<field>=<value>`. A change applies at once, without a restart.

![The twelve cc-pr-tracker rows in /config, found by typing cc-pr in its search box](docs/config.png)

| Row | Field | Default | What it does |
| --- | --- | --- | --- |
| Mute all PR alerts | `muteAll` | off | Lines keep updating; nothing toasts, flashes, sounds, notifies cmux or tells Claude. Its help text says how many PRs are watched and muted. |
| Alert on | `alertOn` | every change | `every change`, `failures and ready to merge` (a required check newly failing, or the merge state turning green), or `failures only`. |
| Tell Claude about changes | `notifyClaude` | on | The note Claude reads after an alert. |
| Alert sound | `sound` | on | The macOS sounds; the toast, strip and cmux notification stay. |
| Poll every (seconds) | `pollSeconds` | 60 | 30 to 3600; a value outside is held to the nearer end. One GraphQL call per PR per poll. |
| Auto-watch PRs | `autoWatch` | answers and gh pr create | `answers and gh pr create` (also PRs read with `gh pr view` and the like), `gh pr create only`, or `off`. Pasted URLs are always watched. |
| Remember watched PRs | `remember` | this session | `this session`: resuming it brings the list back, a new session starts empty. `this project`: every new session in the directory watches the list. |
| Stop watching merged or closed PRs | `stopWhenDone` | off | A PR's line goes away once it merges or closes, with a toast saying so. Turning it on drops the lines already done. A PR you paste that is already merged stays until you stop it or turn this on. |
| Stop watching after (minutes) | `stopAfterMinutes` | 0 | With **Stop watching merged or closed PRs** on, how long a done PR keeps its struck-through line first; the poll that sees it done still alerts. 0 drops it on that poll. 0 to 1440. |
| Keep at most N merged or closed PRs | `maxDone` | 0 | When more watched PRs than this are merged or closed, the ones that finished first (by GitHub's merge or close time) go, with a toast; the newest N stay struck through. Open PRs never count. Works on its own or with **Stop watching merged or closed PRs**, whichever limit comes first. 0 keeps them all. |
| Show steps | `showSteps` | off | Each line shows the PR's own steps as `step k/n · NN% · <current step>` in place of the check counts: every check on the head commit in the order it started, a review step when GitHub reports a review decision or a requested reviewer, a merge-queue step when the PR was queued, the merge, then every workflow job and deployment on the merge commit. A merged PR stays live until those finish green (a cancelled run counts as skipped, and only the newest run of a job and the newest deploy per environment count), and a failed one alerts and shows `after-merge failed`. See [Steps](#steps). |
| Count all checks | `allChecks` | off | The line counts and alerts on every check, not only the required ones; the details panel and `pr_status` list every optional check. |
| Alert on review changes | `alertOnReview` | off | The review decision moving (for example to `approved` or `changes requested`) alerts too, whatever **Alert on** is set to. |
| Flash strip | `flash` | on | The one-second `● PR checks changed` strip above the prompt. The toast, sound, cmux pane flash and notification stay. |
| Link PR labels | `linkLabel` | off | Make each line's PR/MR label a clickable link. Off by default because terminals that draw a link's URL after its label let long URLs (such as GitLab merge requests) fill the line; hover the line and press `open` or `copy` instead. Check links in the details panel stay clickable. |
| Show PRs in the transcript | `transcript` | when no band is drawn | `when no band is drawn` (claude.ai/code on the web, the mobile app), `always`, or `never`: each PR's first status and every alert as a transcript line, and a summary in the status line. `/prs` works either way. |

## Steps

With **Show steps** on, a line reads `repo#7 · blocked · review required · step 3/6 · 50% · e2e ● · Fix it`. Nothing is made up: every step is something GitHub reports for that PR, all from the one GraphQL call each poll already makes.

- **Before the merge**, the steps that the repo's last settled merge set off stand in, marked expected, so the count doesn't jump at the merge.
- **A running step** moves the percent by its elapsed time over the repo's median for that step. Durations are kept in `$.store` as they finish: the last 20 per step, at most 200 steps per repo. The details panel shows each step's time, as `4m10s of ~5m00s` while it runs.
- **A failing optional check** is listed, but it neither counts nor holds the percent back.
- **A merged PR** is done only when every job and deployment on its merge commit has finished green. Until then its line stays live and it keeps being polled. A failed job or deploy shows `after-merge failed`, alerts once, and keeps the line. A cancelled run counts as skipped, and a re-run job or a re-deploy to the same environment replaces the earlier attempt. **Stop watching merged or closed PRs** and **Keep at most N** treat the PR as done once it settles; `/pr-clear` and `clear done (N)` remove it anyway, so a run waiting for approval never pins a line.
- **Over REST** (sessions that refuse GraphQL), lines fall back to the check counts.

## Troubleshooting

- **Pasting a URL just sends it to the model.** The mod did not load. Run `/plugin`: the dim `mods active` line should name cc-pr-tracker. If not, check `claude --version` is 2.1.287 or later, the plugin is enabled in the **Installed** tab, the session was not started with `--safe-mode`, and `disableAllHooks` is not `true` in your settings. On a build before 2.1.287, set `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1`.
- **`gh failed: …` on the line.** Run `gh pr view <url>` in a terminal. Usually `gh` is not logged in or has no access to that repo. In a claude.ai/code cloud session, `GitHub access to this repository is not enabled for this session` means the repo was not added to the session.
- **Nothing shows on claude.ai/code or the mobile app.** Run `/prs`. If it answers but no transcript lines appear after a change, check **Show PRs in the transcript** in `/config` is not `never`.
- **`Required checks: none reported` in details.** The repo has no branch protection with required checks. The line still shows the merge state and review.
- **No sound.** Only macOS with `/System/Library/Sounds` present plays sounds.
- **Hover buttons never appear.** Your terminal does not report the mouse. Turn on **Link PR labels** in `/config` for Cmd+click, and pasting the URL again still works.
- **Cmd+click does nothing.** Make sure **Link PR labels** is on in `/config`, and note that some terminals do not render hyperlinks. Hover the line and press `open`.
- **Claude does not know about a change.** The note needs Claude Code 2.1.289 or later and **Tell Claude about changes** on in `/config`; a muted PR, **Mute all**, or **Alert on** set narrower than the change sends none. Claude reads the note on its next turn, so ask after the toast.
- **Watched PRs disappeared.** They are kept with the session that watched them: resume it, or set **Remember watched PRs** to `this project`. A `/clear` drops the PRs Claude brought in. Paste the URLs again.

## Limits

- Polling is every 60 seconds by default (`pollSeconds` in `/config`) through `gh`, one GraphQL call per PR per poll.
- The watch list is stored per session, or per project directory under `remember: this project` (`$.store`); a hot reload keeps the lines as drawn (`$.state`). A session's list not polled for 30 days is deleted.
- The area above the prompt has a limited number of rows, about half the terminal. Very many PRs will scroll.
- A headless `claude -p` run never draws; `/prs` still answers there, so `claude -p "/prs <PR URL>"` prints a PR's status.
- The line, the hover buttons and the details panel are the terminal's and the desktop app's. On the web and the mobile app it is `/prs`, transcript lines and the status line (see [On the web and on your phone](#on-the-web-and-on-your-phone)).
- Over REST (sessions that refuse GraphQL), a check counts as required when the base branch's protection or rulesets name it; a branch whose protection the token cannot read leaves every check optional. The review decision is read from each reviewer's latest review, so `approved` shows even on a repo with no review rules.
- A PR created in the browser or from another terminal must be pasted. Claude only auto-watches PRs whose URL appears in its answer or in `gh pr create` output, or that it reads with `gh pr`. A `gh pr` call by number or branch in a command that also changes directory (`cd`, `pushd`, `Set-Location`) is watched only with `-R owner/repo`, since the plugin looks the PR up from the session's own directory.
- Merged PRs are not polled on the timer; closed ones are, so a reopen shows. Their lines stay until you stop them or run `/pr-clear`, unless **Stop watching merged or closed PRs** is on.
- GitHub PR URLs (`github.com`) and GitLab MR URLs (`gitlab.com` and self-hosted GitLab instances, including nested subgroups) are recognised; GitHub Enterprise hosts are not. GitLab MRs are polled over GitLab's REST API via `glab api` (required vs optional checks follow each job's `allow_failure` flag; **Show steps** falls back to check counts for GitLab MRs).
- GitHub's rate limit is not handled specially; a refused poll shows `refresh failed` and the next one retries.

## How it works

The plugin is one hooks module, `hooks/register.tsx`. It hooks these events:

- `prompt.submit` reads PR URLs from your prompt and starts or stops watching.
- `turn.complete` reads PR URLs from Claude's final answer, and `tool.call` on Bash and PowerShell reads the URL `gh pr create` prints and the PR a `gh pr view|diff|checks|review|merge` call names.
- `ui.render` on `AbovePrompt` draws the lines; on `Pane` it draws the details panel. Under **Show steps**, `hooks/steps.ts` turns each poll's answer into the steps, the percent and the after-merge state; it is pure and runs no process.
- `session.start` reads the settings, restores the list, registers the `pr_status` tool and the `/prs` and `/pr-clear` commands, and sets up the timer that polls every watched PR.
- `command.run` on `prs` prints the list, toggling any PR URLs given; on `pr-clear` it stops watching every merged or closed PR.
- `session.attach` and `session.detach` re-check whether any surface draws the line, which decides the transcript lines and the status line.
- `config.set` applies a settings change at once; `config.describe` adds the watched and muted counts to the Mute all row.
- `tool.call` on `mcp__cc-pr-tracker__pr_status` polls the asked PRs and answers that tool.
- `session.end` with reason `clear` drops the PRs Claude brought in.

An alert also calls `$.session.append` to add a user-role note Claude reads but you do not see. Because check names come from the PR's own workflows, the note says it is an automated notice and quotes every name GitHub supplies, capped at 100 characters.

The calls that arrived after 2.1.269 (`$.session.root`, `$.state`, `$.session.append`, `$.ui.copy`, the `session.end` event) are each guarded: on an older build the call fails, is logged once, and the plugin carries on in memory as 0.2 did.

Each poll is one read-only GraphQL call through `gh api graphql`: the PR's title, state, merge state and review decision, plus every check on its head commit with GitHub's own `isRequired` flag. Like `gh pr checks`, only the latest run of each check is kept: runs are grouped by app, workflow, event and name, so a re-run replaces the run it superseded while same-named checks from another workflow or event stay separate. The plugin maps check states to the same `pass` / `fail` / `pending` / `cancel` / `skipping` buckets that `gh pr checks` uses. When GitHub refuses GraphQL (a claude.ai/code cloud session says `GraphQL is not available`, or any HTTP 403), the session switches to the REST API for good: the PR, its head commit's check runs and statuses, its reviews, and the base branch's protection and rulesets, four to six calls per PR per poll. A failed poll keeps the previous values and marks the line `refresh failed`, so a network blip is not reported as a change. Every call has a 30-second timeout.

### Several gh accounts

When `gh auth status` lists more than one github.com account at session start, each GitHub PR is polled as one of them:

- The first poll records the active account with the PR (`$.state` and the stored watch list keep the login, never the token).
- That account's token is read once with `gh auth token --hostname github.com --user <login>`, kept in memory only, and passed as `GH_TOKEN` to the PR's `gh api` calls. On an HTTP 401 it is read once more.
- When a poll answers `Could not resolve to a Repository` or HTTP 404, or the PR's account has since been logged out, every other logged-in account is tried once for that PR. The account that sees it is kept for the PR, and for its owner's next PRs in this session.

With one account, with `GH_TOKEN` or `GITHUB_TOKEN` already set (a cloud session), or with a `gh` too old for `gh auth status --json`, polls run as `gh`'s own account as before. The mod never runs `gh auth switch`.

## Develop

```sh
claude plugin test .                                  # register.test.ts (pure helpers) and hooks.test.ts (every hook against the engine, gh faked)
bunx @biomejs/biome@2.5.15 lint --error-on-warnings   # lint only (biome.jsonc); the code keeps its own style
claude plugin validate .                              # the manifests, and the events and $ calls the module uses
```

The tests need no login: nothing calls a model, and `gh` is answered by the tests. GitHub Actions (`.github/workflows/test.yml`) runs the validate and test steps on Claude Code 2.1.289 and the latest release, and the lint step, on every push to `main` and every pull request.

For type checking, load the plugin once (`claude --plugin-dir .`). Claude Code then writes this build's API types to `.claude-plugin/types/`, which is git-ignored and which `tsconfig.json` reads; `tsc` fails with a missing `claude-code` module until it exists. Then:

```sh
bunx -p typescript tsc -p .
```

Edits hot-reload into a running session. If a reload fails partway, the transcript says so; restart the session.

## License

MIT. See [LICENSE](LICENSE).
