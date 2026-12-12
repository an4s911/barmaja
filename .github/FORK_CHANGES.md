# Barmaja vs. upstream T3 Code

Everything Barmaja changes relative to the upstream [T3 Code](https://github.com/pingdotgg/t3code) nightly it is built from. Anything not listed here behaves exactly like upstream.

To see the exact code difference, compare the `anas` branch with the upstream nightly tag it sits on: `git log <upstream nightly tag>..anas`.

## Features

### Pinch to zoom

A **Pinch to zoom** setting (Settings → Appearance → Interface → Advanced, desktop app only, off by default). When on, pinching on a touchpad or touchscreen zooms the app in place, like pinch zoom in a browser: the page is magnified around your fingers without reflowing, up to 5x. It works in the main window, thread pop-outs, and Browser panel pages, and is separate from **Ctrl+=** app zoom. Upstream keeps pinch zoom off (Electron's default).

While the setting is on, the background grain uses a pre-rendered image of the same noise (`apps/web/src/assets/surface-grain-*.webp`) instead of upstream's SVG noise filter, which Chromium had to redraw each time the zoom crossed a level, freezing the pinch for about 300 ms. It looks the same. With the setting off, upstream's grain is untouched.

### Middle-click autoscroll

A **Middle-click autoscroll** setting (Settings → Appearance → Interface → Advanced, desktop app only, off by default). When on, middle-click empty space in a thread or a Browser panel page, then move the mouse to scroll, like Chrome on Windows. It turns on Chromium's `MiddleClickAutoscroll` Blink feature, which Chromium reads only at launch, so the change takes effect after a restart.

### Full-height terminal drawer

A **Terminal: Toggle Maximized** keybinding command (Settings → Keybindings, unbound by default). While the bottom terminal drawer is open, it expands the drawer to fill the chat column, and pressing it again restores the previous height. Dragging the drawer's edge also leaves full height.

### Change review

Review a thread's changes one logical change at a time instead of file by file. Open it with the review button in the diff panel, or **Review thread changes** in the command palette. Each change has a plain explanation, before and after notes, and the code (collapsed, with line numbers). Visual changes can show **Before** and **After** screenshots side by side. Minor edits such as wiring, renames, copy, and tests are gathered into one **Minor changes** step at the end. Use **Previous** and **Next** (or the arrow keys) to move between changes, or click a step in the progress bar.

The thread's agent writes the review as it works: after each turn that changed files it saves that turn's changes with the `t3_change_review_save` tool, taking before screenshots before it edits anything visual. A change the agent revises keeps its place, gets an **Updated** tag, and counts as not viewed again. Details shows how often and when it was last updated.

On each change you can leave a comment or request a change. **Finish review** shows what you left. **Request changes** queues one structured message to the thread's agent. **Approve** only marks the review done and sends nothing.

Good to know:

- When the agent saved no review, **Generate review** asks the **Change review model** (Settings → Threads; off by default, so your text generation model is used) to group the thread's full diff. Nothing is generated until you click it, and it can cost money with a paid provider. Generated reviews have no screenshots.
- When the code changes after a review was saved, the review is marked outdated: edits it does not describe are listed by file at the end, and **Regenerate** writes a fresh review with the model. If the model is unavailable, the review falls back to one change per file.
- Reviews are stored with the thread on the server, so they survive restarts and show on every device. Your progress, comments, and requests are saved in the browser.
- Agents only call the tool when they follow its instructions; ask the agent to "save a change review" if it skips one.
- Web and desktop only.

### Upstream sync warning on the update button

A yellow dot appears on the sidebar update button while the fork's automatic upstream sync is blocked by a conflict (an open `sync-conflict` issue in this repo). Click the dot to open the issue. The app checks every 30 minutes.

It's meant for the fork's maintainer, so it's off by default and has no switch in Settings. To turn it on:

1. Quit Barmaja.
2. Open `~/.t3/userdata/client-settings.json` (or `$T3CODE_HOME/userdata/client-settings.json` if you set `T3CODE_HOME`).
3. Add `"forkSyncWarningsEnabled": true` next to the other settings (mind the commas: the file is JSON).
4. Start Barmaja.

Remove the line, or set it to `false`, to turn it off again.

## Branding

- The app is named **Barmaja**: window title, About dialog, app name, and the Linux link-handler entry.
- App and web icons use the Barmaja monogram. The in-app "T3" mark is replaced by the monogram, and the sidebar and standalone-page "T3 Code" logo by the Barmaja wordmark.
- The Linux AppImage is `Barmaja-x86_64.AppImage`.
- Internal identifiers are unchanged (app ID `com.t3tools.T3Code`, data folders, `~/.t3`), so data, settings, and connections carry over from T3 Code.
- Brand files live in [`branding/`](../branding/).

## Releases and updates

- Versions are the upstream nightly plus a suffix: `<upstream nightly>.anas.<n>`, for example `0.1.16-nightly.20261209.5954.anas.3`. These still count as nightly builds.
- The in-app updater reads this repo's [Releases](https://github.com/an4s911/t3code/releases) instead of upstream's.
- T3 Connect uses upstream's public production settings, so sign-in and remote access work as upstream.
- Only a Linux x64 AppImage is built. There are no macOS, Windows, mobile, CLI (npm), or hosted web builds.

## Automation

- [`.github/workflows/anas-fork.yml`](workflows/anas-fork.yml) runs every hour. When upstream publishes a new nightly, it merges it into `anas` and pushes. A merge conflict opens a `sync-conflict` issue instead.
- Every push to `anas` builds the AppImage and publishes the next `.anas.<n>` release, which closes any open conflict issue.
- Upstream's own workflows are disabled in this repo.

## Not changed

- Translations: new Barmaja labels show in English in every language.
- Everything else, including servers, providers, threads, and settings, is upstream as-is.
