# Barmaja vs. upstream T3 Code

Everything Barmaja changes relative to the upstream [T3 Code](https://github.com/pingdotgg/t3code) nightly it is built from. Anything not listed here behaves exactly like upstream.

To see the exact code difference, compare the `main` branch with the upstream nightly tag it sits on: `git log <upstream nightly tag>..main`.

## Features

### Pinch to zoom

A **Pinch to zoom** setting (Settings → Barmaja, desktop app only, off by default). When on, pinching on a touchpad or touchscreen zooms the app in place, like pinch zoom in a browser: the page is magnified around your fingers without reflowing, up to 5x. It works in the main window, thread pop-outs, and Browser panel pages, and is separate from **Ctrl+=** app zoom. Upstream keeps pinch zoom off (Electron's default).

While the setting is on, the background grain uses a pre-rendered image of the same noise (`apps/web/src/assets/surface-grain-*.webp`) instead of upstream's SVG noise filter, which Chromium had to redraw each time the zoom crossed a level, freezing the pinch for about 300 ms. It looks the same. With the setting off, upstream's grain is untouched.

### Middle-click autoscroll

A **Middle-click autoscroll** setting (Settings → Barmaja, desktop app only, off by default). When on, middle-click empty space in a thread or a Browser panel page, then move the mouse to scroll, like Chrome on Windows. It turns on Chromium's `MiddleClickAutoscroll` Blink feature, which Chromium reads only at launch, so the change takes effect after a restart.

### Full-height terminal drawer

A **Terminal: Toggle Maximized** keybinding command (Settings → Keybindings, unbound by default). While the bottom terminal drawer is open, it expands the drawer to fill the chat column, and pressing it again restores the previous height. Dragging the drawer's edge also leaves full height.

### Change review

Review a project's changes one logical change at a time instead of file by file. It is off by default: turn on **Change review** in Settings → Barmaja. Then open it from the right panel's **+** menu (**Change review**) or **Open change review** in the command palette. To toggle it with a key, bind **Change Review: Toggle** in Settings → Keybindings (there is no default key): it opens the right panel on Change review, and closes the panel when Change review is already showing.

The panel lists everything in the project waiting for review: changes not pushed yet, each worktree and branch not merged into main, and pull requests you added. Search by branch or worktree name, pull request number or title. Escape clears the search. **To view** comes first, with the most steps left to view at the top, followed by **Viewed**. An eye shows how many review steps remain. It turns grey with no number when you finish, so only approved rows show a green check, and the row stays put until you refresh or reopen the panel. Sources without a saved review show **No review yet** and come last in **To view**. Each row shows its size, whether an agent saved its review, and an amber **N not described** when some files' edits aren't in the saved review. A speech-bubble icon with a number shows how many comments you left on its changes and their parts, and an amber flag marks a review where you asked for changes. Hover either one to see how many. An amber dot marks changes that are not committed yet. Approved rows move to **Approved** and rejected rows to **Rejected** at the bottom; both come back when their code changes. Merged branches and closed pull requests drop out. The list updates when a turn ends, or with **Refresh**. Switching to another right-panel tab keeps the list and the selected review up to date while the Change review tab stays open. Going back to the list keeps its scroll position and tints the row you opened last.

On the default branch, pushing changes retires their descriptions. Edits still waiting to be pushed stay in the review, even when a later change touches the same files.

A branch or worktree is compared with the branch it was made from, not always the default branch: the base T3 recorded for it (`branch.<name>.t3-merge-base`, set when T3 creates a worktree from a branch), then its upstream, then the default branch, the same base the branch status and pull request flows use. When that base exists both locally and on the remote, the review starts from whichever copy is nearer, so commits on the local base that aren't pushed yet stay out of the review; a branch with no recorded base counts the local default branch the same way. On its agent's first save, a branch's review gets a fixed starting commit: the branch or commit the agent names in `base` (for a branch made from another branch), else where the branch left its base. From then on the review shows everything after that commit, uncommitted edits included. When a rebase drops that commit, the review says so and the agent must name a new start. To change it, set that config by hand, for example `git config branch.idea/x.t3-merge-base work`. While you walk a review, its header shows the branch in small grey text next to the title; hover the title to see the commit it starts after, or the base it is compared with.

Pick a row to walk its changes. Each change has a plain explanation; project terms in it explain themselves on hover or tap. Its parts are a short list of titles that open to before and after notes, an example and the code (collapsed, with line numbers, and wrapping if you like). While you scroll through code, its **Code** row and the current file's name stay pinned at the top, wherever the code sits. When a change has screenshots, its other parts fold into **How it works** below them. Visual changes show the agent's **Before** and **After** screenshots side by side, framed like a browser window, with the changed area marked in red (dashed on Before, solid on After). Screenshots taller than wide, like a phone's, show whole up to 60% of the window's height, so they sit at phone size instead of filling the width. Very long pages (more than two and a half times taller than wide) keep a readable width and scroll inside a short frame instead. When a screenshot is cut off, **Show full height** (under the screenshots, or the arrows icon beside the theme switch) grows Before and After together so they scroll with the rest of the review; **Collapse**, or the same icon, brings back the short frames. **Close-up** zooms in on that area. When the agent captured the site's light and dark themes, a switch shows either. Click a screenshot or recording to open it full size, red marker included; its Before, After and other theme open together, so the arrow keys step through them. A visual change keeps its code in a **Code** row below the screenshots. A new page shows its one screenshot and the pages linking to it; hover one with an image icon to see the link, and click its screenshot to open it full size. A deleted page shows whether links still point to it and where it redirects. Animations play as short recordings, with pause and progress. Minor edits are gathered into one **Minor changes** step at the end, one line each that opens like a part. Files whose edits the saved review doesn't describe are listed in one last step, **Not described: N files**, one line per file that opens to its code. In the review panel next to a thread, the Files icon on each file in the code opens that exact file, as it is now in the reviewed branch or worktree, in a new Files tab, the same way a file link in chat does: editable when it is in the thread's own folder, view only otherwise. It is greyed out for a file the change deletes and for code not checked out on this machine (a pull request, or a branch without a worktree), and hidden on the standalone `/review` page. Use **Previous** and **Next** (or the arrow keys) to move between changes, or click a step in the progress bar. Hover a step to see what it is: once one step's tooltip shows, moving along the bar shows the others at once, even after a brief slip off it.

Change Review messages in chat show the action and source together. Quoted notes, requests and comments stay separate from agent instructions, including in follow-ups.

Agents write the review as they work: after each turn that changed files, the agent saves that turn's changes with the `t3_change_review_save` tool, and they join the review of the branch or worktree it works in. A change the agent revises keeps its place, gets an **Updated** tag, and counts as not viewed again.

On each change you can leave a comment or request a change, and on each of its parts too: the small comment and flag icons on a part's title line (faint until you point at the row, open it or leave something), beside each screenshot heading, and on each line of **Minor changes** and **Not described**. A change with a single part keeps only the change's own buttons. What you left on a part shows as a short quote under its title, and the message to the agent lists it under its change with the part's title. If the agent revises a change and a part's title no longer exists, what you left there moves to the change itself, naming the part it was on. The list's counts and **Finish** include part feedback. **Finish** shows what you left, grouped by change, with an overall note. There you mark the review **Request changes**, **Reject** (the note can say why) or **Approve**; each can be undone, and only one holds at a time. Marking sends nothing. Like approval, a rejection belongs to the exact code and clears when the code changes.

**Send feedback (N)** at the top of the list (just the send icon and N when the panel is narrow) opens a box where you can add an optional note. **Send** puts that note first, followed by all unsent feedback in one message queued to the open thread. **Cancel** or Escape closes the box without sending. Double-click **Send feedback** to send straight away, without the box or a note. Feedback includes approvals, rejections, change requests, comments and notes, grouped by source, including text you wrote without pressing **Request changes**. N counts the sources with something unsent. Sending twice never repeats anything; editing a sent item makes it unsent again. An approval tells the agent to go ahead with exactly that code: push the default branch, merge a branch or worktree into its local base branch (without pushing that branch, whose merge then gets its own review), or merge a pull request, after checking with `t3_change_review_read` that it is still approved and not outdated. For a branch, the approval covers only the changes after its starting commit. A rejection tells it to check that the rejection still holds, then undo only those changes and report the last commit hash first. Agents can use `t3_change_review_read` to check `approved`, `rejected` and `outdated`.

To review a pull request, click **Add to change review** in its header, or the checklist icon on its row in a thread's linked items. Click **In change review** to take it out again. You can also ask an agent to add a pull request to the change review or take it out (`t3_change_review_add_pull_request`).

To review from a phone, open the standalone page at `/review`: it shows only Change review, with a project picker. To reach it from a phone, set **Change review page port** in Settings → Barmaja (for example `3774`). On that port every other page redirects to `/review`. Then map a tailnet address to the port with `tailscale serve --bg --https=8444 http://127.0.0.1:3774` and enter that address as **Change review phone address**. The panel then shows an **Open on phone** button with a QR code of the address. The phone signs in once, like any new browser. The page always follows the device's light or dark mode, and works only while Barmaja runs.

With no thread open, as on the standalone page, feedback and requests go to the project's **Requests go to** thread. If none is chosen, they go to the thread that saved the review; if that thread is gone, you pick one. A new thread is never started. Agents can set the thread with `t3_change_review_set_request_thread`.

Good to know:

- When no agent saved a review, **Generate review** sends a short message to the thread you have open, asking its agent to write the review with the change-review tools. Agents can read any source's review with `t3_change_review_read` and save to it with `t3_change_review_save`.
- When the code changes after the agent last saved a review, the review is marked outdated. When some files' edits aren't described yet, the list row says how many, and they are listed in the last step. **Update review**, in the outdated notice or on that last step, asks the open thread's agent to bring it up to date. `t3_change_review_save` replies with the start, the number of files and how many aren't described. Saved changes whose code is gone are hidden.
- After you merge an upstream release locally, **not pushed yet** shows only your conflict fixes and your own commits, not all of upstream. Barmaja treats a merged-in commit as upstream when another remote than the main one (such as `upstream`) has it.
- A very large diff is cut and marked as cut, and every changed file is still listed.
- Agents keep review text short: titles up to 80 characters, other text up to 140.
- Reviews, your progress and approvals are stored per project on the server, so they show on every device.
- While change review is off, agents do not see the change-review tools.
- Web and desktop; on a phone, use the standalone page.

### Upstream sync warning in the sidebar

A yellow dot appears in the sidebar footer while the fork's automatic upstream sync is blocked by a conflict (an open `sync-conflict` issue in this repo). It sits on the update button when that shows, and otherwise takes the update button's place on its own, since no new releases ship during a conflict. Click the dot to open the issue. The app checks every 30 minutes.

Turn on **Sync warnings** in Settings → Barmaja in the desktop app. It is off by default. Existing values of `forkSyncWarningsEnabled` still apply.

## Branding

- The app is named **Barmaja**: window title, About dialog, app name, and the Linux link-handler entry.
- App and web icons use the Barmaja monogram. The in-app "T3" mark is replaced by the monogram, and the sidebar and standalone-page "T3 Code" logo by the Barmaja wordmark.
- The Linux AppImage is `Barmaja-x86_64.AppImage`.
- Internal identifiers are unchanged (app ID `com.t3tools.T3Code`, data folders, `~/.t3`), so data, settings, and connections carry over from T3 Code.
- Brand files live in [`branding/`](../branding/).

## Releases and updates

- New releases use `<upstream nightly>.barmaja.<n>`, for example `0.1.17-nightly.20261215.6275.barmaja.1`. If you're on an older `.anas.<n>` release, [replace the AppImage once](README.md#upgrading-from-older-versions) to keep receiving nightly updates.
- Update highlights show a bold title and a description, even when a separate co-author credit follows the release note. Identical highlights appear once.
- The in-app updater reads [Barmaja releases](https://github.com/an4s911/barmaja/releases). The sync warning and release notes default to the renamed repository, `an4s911/barmaja`.
- T3 Connect uses upstream's public production settings, so sign-in and remote access work as upstream.
- Only a Linux x64 AppImage is built. There are no macOS, Windows, mobile, CLI (npm), or hosted web builds.

## Automation

- [`.github/workflows/anas-fork.yml`](workflows/anas-fork.yml) runs every hour. When upstream publishes a new nightly, it merges it into `main` and pushes. The sync uses a full checkout so Git has the file history it needs for the merge. Only merge conflicts open a `sync-conflict` issue.
- On pushes to `main`, the workflow runs upstream’s `vp run check`. A failed check blocks the release.
- Once the check passes, the workflow builds the AppImage and publishes the next `.barmaja.<n>` release, which closes any open conflict issue.
- Upstream's own workflows are disabled in this repo.

## Not changed

- Translations: new Barmaja labels show in English in every language.
- Everything else, including servers, providers, threads, and settings, is upstream as-is.
