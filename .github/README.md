<p align="center">
  <a href="https://github.com/an4s911/barmaja"><img src="/branding/barmaja-icon-512.png" alt="Barmaja" width="112" height="112"></a>
</p>

<h1 align="center">
  <a href="https://github.com/an4s911/barmaja">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="/branding/barmaja-wordmark-white.svg">
      <img src="/branding/barmaja-wordmark-black.svg" alt="Barmaja" height="48">
    </picture>
  </a>
</h1>

**Barmaja is an unofficial, personal fork based on the [T3 Code](https://github.com/pingdotgg/t3code) source code. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.**

"T3 Code" and related names, logos, and icons are trademarks of T3 Tools, Inc. and are used here only to describe where the source code comes from. See [TRADEMARK.md](../TRADEMARK.md).

## What this fork is

- `main` is Barmaja's default branch. It tracks T3 Code's nightly releases and includes the fork's changes.
- An hourly check merges new upstream nightlies into `main`. Pushes to `main` publish a Linux AppImage under [Releases](https://github.com/an4s911/barmaja/releases) after checks pass. Versions use `<upstream nightly>.barmaja.<n>`.

See [what's different from upstream](FORK_CHANGES.md) for every feature and branding change.

For the official app, use [t3.codes](https://t3.codes) or [github.com/pingdotgg/t3code](https://github.com/pingdotgg/t3code).

The source code is MIT licensed (see [LICENSE](../LICENSE)). The license does not cover T3 Tools' trademarks.

## Upgrading from older versions

Builds with `.anas` in the version can't recognize the new `.barmaja` versions. Download the latest `Barmaja-x86_64.AppImage` from [Releases](https://github.com/an4s911/barmaja/releases), quit Barmaja, and replace your AppImage. Make the new file executable and open it. Future nightly updates will appear in the app.
