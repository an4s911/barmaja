# Working on Barmaja (agents)

This checkout is **Barmaja**, an unofficial personal fork of T3 Code. Branch `main` is the upstream nightly plus fork commits. The remote `origin` points to `an4s911/barmaja` and `upstream` points to `pingdotgg/t3code`. These rules apply on top of `AGENTS.md`.

## Commits

- Conventional titles with the `fork` scope: `feat(fork): ...`, `fix(fork): ...`.
- Every user-facing `feat` or `fix` carries a release-note trailer in its body. The release script turns it into the update popover bullet (`.github/scripts/fork-release-notes.sh`):

  ```
  Release-note: Short name | One sentence of at most 20 words saying what the user can now do.
  ```

  Same rules as upstream's highlights: a short feature name, then one plain sentence, no hype, no em dashes.

- Commits that only touch docs or CI end their title with `[skip ci]`, so no build is published.

## Every user-facing change

- Add it to [`FORK_CHANGES.md`](FORK_CHANGES.md).
- Keep fork-only files in `.github/` or `branding/` where possible, and keep edits to upstream files small.
- In upstream files, add at most a one-line hook per list or block that calls fork-only code. Put it between two long-standing upstream entries, never at the end of a list or import block, where upstream appends and merges conflict. Keep it where it is when order matters (screens, tool lists, layers, CSS). Never reorder or reformat upstream lines.
- Do not regenerate i18n catalogs (`i18n:generate` reorders hundreds of lines per locale). New strings fall back to English.
- Never use T3 Code's name, logos, or icons for the fork's own branding. See `TRADEMARK.md`.

## Releases

Pushing to `main` builds and publishes the next `v<upstream nightly>.barmaja.<n>` release. Do not create releases or tags by hand.
