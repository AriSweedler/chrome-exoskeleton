---
name: ari-dotfile--submodule-chrome-exoskeleton
description: Work on the Chrome Exoskeleton as a dotfiles citizen — the framework repo at ~/.config/chrome-exoskeleton (public; a dev repo: a plain clone the shared dotfiles repo ignores and the shared Nix flake reads as an input) holds the engine and public plugins, private plugins live in the local tier at ~/.local/share/chrome-exoskeleton/plugins, and `exo` drives link, check, build. Where things go, how each side is committed, and what to do when a check refuses. Commits, pushes and the flake.lock bump follow ari-dotfile--submodule.
---

# Chrome Exoskeleton in the dotfiles

The Chrome extension is a framework plus plugins, split across the two dotfiles
tiers of `/ari-dotfiles` (df = shared, `~/.config`; ldf = local, `~/.local`).
The framework directory is a *dev repo*, not a git submodule (this skill's
name predates that). `/ari-dotfile--submodule` has the layout a dev repo
follows, how commits, the user's push and the lock bump flow, and the generic
failures. This skill has what is exo-specific.

## Layout

The framework is a plain clone on `main` at
`~/dotfiles/.config/chrome-exoskeleton`, linked whole to
`~/.config/chrome-exoskeleton`. The shared repo ignores it, and
`~/dotfiles/.config/dotfiles/dev-repos` lists it. There is no `.gitmodules`,
no gitlink and no `git df submodule …`. The shared flake takes it as the
`chrome-exoskeleton` input (github, `flake = false`), locked in
`~/dotfiles/.config/dotfiles/nix/flake.lock`. Today only
`nix/claude-skills.nix` reads the input, for the names of the skills the repo
carries. `exo` and the build run from the checkout, never from the input.

| Piece | Path | Tier |
|---|---|---|
| Framework (= the public repo) and its public plugins under `plugins/` | `~/.config/chrome-exoskeleton/`, upstream `github.com/AriSweedler/chrome-exoskeleton` | the framework repo (a dev repo; df ignores it) |
| Skills that travel with the framework (this one) | `~/.config/chrome-exoskeleton/skills/<name>/`, linked into `~/.claude/skills` by the shared flake (`nix/claude-skills.nix`); a new one gets its link at the `dotfiles switch` after its commit | the framework repo |
| `exo`, the driver | `~/.config/bin/exo`, a df link that resolves to the checkout's `bin/exo` | df |
| Private plugins | `~/.local/share/chrome-exoskeleton/plugins/<name>/` | ldf |
| `env.zsh` (node for hooks), `denylist.txt` (what the public repo must never contain), `plugins/{tsconfig.json,eslint.config.js,package.json}` (editor and Playwright config) | `~/.local/share/chrome-exoskeleton/` | ldf |

`exo status` lists which plugins are mounted from which tier.

**Edit and stage a plugin at its real path**: `plugins/<name>/` in the framework
or `~/.local/share/chrome-exoskeleton/plugins/<name>/`. A *mount* is the symlink
`exo link` puts at `~/.config/chrome-exoskeleton/src/plugins/<name>`; never edit
through a mount and never `git add` one, in either tier.

## Rules

- **Tier test: do you use that site only as an employee?** Then the plugin is
  ldf, public SaaS included (Buildkite, Greenhouse). Everything else is df.
  If the request does not settle it, ask; if you must guess, guess ldf
  (ldf → df later is a `git mv`; df → ldf after a push is a public history
  rewrite). Neither tier tracks snapshots (`examples/*.html`).
- **The framework repo is public: files AND commit messages.** `exo check`
  greps tracked files and your `user.email`, `.githooks/commit-msg` greps the
  message, both against the local tier's `denylist.txt`; on a machine without
  that file nothing is enforced, so review the diff by eye.
- **Framework commits**: `/ari-dotfile--submodule` § Working in one (on `main`,
  explicit paths, `git -C ~/.config/chrome-exoskeleton add <files>`). Run
  `exo check` yourself first. Messages are conventional commits as in the log:
  `feat(plugins): <name> — <summary>`, `fix(exo): …`, `docs(skills): …`;
  scopes `plugins`, `exo`, `skills`, `e2e`, `ci`, `docs`, `lib`, `lifecycle`.
- **The push is the user's**: `/ari-dotfile--submodule` § Pushing. Local-tier
  commits push at once with `git ldf push` (`/ari-dotfiles`).
- **`exo` owns the toolchain.** Never bare `npm`/`npx` in the framework
  (`exo deps <npm args>` pins the registry so the public lockfile never records
  the work mirror); new plugins come from `exo new`, never a hand-made
  directory; run `exo link` after `git ldf pull`, after the framework checkout
  moves (Sync a machine), or after any manual change under a plugin root. If
  `exo` is not on `PATH`, run `~/.config/chrome-exoskeleton/bin/exo`; never
  substitute raw `npm run`.

## Commands

`exo -h` is authoritative; this is the short list.

| command | does |
|---|---|
| `exo link` | mount every plugin at `src/plugins/<name>`; prune stale mounts |
| `exo check [--e2e]` | lint, prettier check, tsc, vitest, lockfile-registry assert, leak grep, identity check; `--e2e` adds a build and Playwright (~90 s) |
| `exo build [--personal]` | `dist/` for Load unpacked; `--personal` builds without the local tier into `dist-personal/` (run before shipping a framework change). A loaded dist reloads itself after every build |
| `exo dev` | rebuild `dist/` on every save (`vite build --watch`): the edit loop, no dev server |
| `exo format [--check]` | prettier over framework and mounted plugins |
| `exo status` | mounts per tier, dangling mounts, build age, snapshots |
| `exo deps <npm args>` | npm, registry pinned to npmjs |
| `exo new --name <slug> --tier df\|ldf [--kind page\|tab\|handler]` | scaffold (default kind `page`) and mount |

Both `exo check` and `exo build` end with an `[OK]` line; anything else is a failure.
`exo check --e2e` builds into `dist-e2e/`, never into the `dist/` the user has loaded.

## Hooks

| hook | fires on | runs | skip |
|---|---|---|---|
| `~/.config/chrome-exoskeleton/.githooks/pre-commit` | every framework commit | `exo check` | never |
| `~/.config/chrome-exoskeleton/.githooks/commit-msg` | every framework commit | denylist grep of the message | never |
| `~/.config/git/local-dotfiles-hooks/pre-push` | `git ldf push` touching `share/chrome-exoskeleton/` | `exo check --e2e`; prints `[EXO-PREPUSH] passed\|failed`; no line = out of scope | `EXO_PUSH_E2E=0`, only when the user asks |

`core.hooksPath` for the framework is set by `exo deps ci` (the package.json
`prepare` script); a fresh checkout has no hooks until then.

## Workflow

Change under `~/.local/share/chrome-exoskeleton/` → Private plugin. Change
under `~/.config/chrome-exoskeleton/` → Framework. Both at once → Framework
first, then the local tier. Every workflow ends with `exo build`; the loaded
extension picks the build up by itself (see Load the build). Never tell the
user to reload the extension card unless the build changed something Chrome
rejected.

### New plugin

```zsh
exo new --name <slug> --tier df|ldf --kind page|tab|handler
```

Edit per `~/.config/chrome-exoskeleton/docs/writing-a-plugin.md`, then continue
with the tier's workflow below.

### Private plugin (local tier)

1. `exo check`. Stop and fix if it fails.
2. `git ldf add ~/.local/share/chrome-exoskeleton/<plugins/name | file> && git ldf commit -m "chrome-exoskeleton: <name>: <what changed>"`,
   e.g. `chrome-exoskeleton: spinnaker: 'M' opens every monitoring link`. A
   commit touching only `examples/*.html` stages nothing: that is the exclusion
   working, not an error.
3. `git ldf push` (5-minute tool timeout: the hook builds and runs the browser suite).

### Framework or public plugin

1. `exo check`; identity: `git -C ~/.config/chrome-exoskeleton config user.email`
   is the personal address.
2. Commit per **Rules**; `exo build --personal` before shipping a framework change.
3. `/ari-dotfile--submodule` § Pushing and § Verify: the user's `dotfiles push`
   pushes the repo, then bumps the lock: `nix flake update chrome-exoskeleton`
   and a shared-tier commit of `flake.lock` alone,
   `chrome-exoskeleton: bump to <sha> (<subject>)`. Before the push,
   `dotfiles switch` already builds from the checkout's HEAD: it overrides the
   input with it.

Skills in `~/.config/chrome-exoskeleton/skills/<name>/` follow these same steps;
they are files of this repo, not of the shared tier (`git df add` cannot see
them: the shared repo ignores the checkout).

### Load the build

`exo build`. A loaded extension notices the new build within about a second,
reloads itself, swaps its content script into the open tabs (no page reloads)
and toasts once in the active page. The extension card is only for the first
load per profile (Load unpacked `~/.config/chrome-exoskeleton/dist`;
`dist-personal/` for a personal-only build) and for a build Chrome rejected.
While iterating, `exo dev` does the build on every save.

**One ID, so one copy per profile.** `manifest.json` carries a `key`, so Chrome
takes the extension ID (`jlmloooodpmalocmdeaidemlajfljemd`) from the key, not from
the load path. `~/.config/chrome-exoskeleton/dist`, the path it resolves to
(`~/dotfiles/.config/chrome-exoskeleton/dist`, which a file picker can hand back),
`dist/` and `dist-personal/` all share that ID, and Chrome refuses a second card
with it. Never remove the `key`, and never regenerate it: the ID changes, every
profile has to remove its card and Load unpacked again, `chrome.storage` is lost,
and the native host's allowed origin (`nix/chrome-exoskeleton.nix` in the shared
tier) must change with it. A card from before the key has another ID: the user
removes it (`dotfiles healthcheck` names it).

### Sync a machine

`dotfiles pull` moves the lock, never the checkout. Bring the checkout up
first (`/ari-dotfiles` § After `dotfiles pull` on any machine), then refresh:

```zsh
git -C ~/.config/chrome-exoskeleton pull --ff-only origin main
exo link && exo build
```

If `package-lock.json` changed, `exo deps ci` first. Fresh machine:
`dotfiles apply dotfiles_repo` clones a missing checkout, then
`dotfiles apply chrome_exoskeleton` sets the commit identity, runs
`exo deps ci` (wires the hooks) and `exo build`; `dotfiles healthcheck` reports
the step's verdicts (identity, deps, `dist/`, Chrome loading it). Then Load
unpacked. On a personal machine node must be on `PATH` (no `env.zsh`) and
there is no denylist.

## When it fails

Never `--no-verify`, in any repo. Never edit `denylist.txt` to make a check
pass. A checkout off `main`, `dotfiles push` log lines, a lock bump that
failed or was refused: `/ari-dotfile--submodule` § When it fails.

| symptom | cause | do |
|---|---|---|
| `exo check`: `denylisted identifiers in tracked framework files` | a company hostname, id or ticket number in the public tree | move the plugin or the identifier to the local tier; re-run |
| `exo check`: `commit identity matches the denylist` | work `user.email` in the framework repo | `git -C ~/.config/chrome-exoskeleton config user.email <personal address>` |
| `exo check`: lint, prettier, tsc or vitest red | code | fix (`exo format` for format-only); commit again |
| `git ldf push` prints `[EXO-PREPUSH] failed` | the suite failed; the commit stands, nothing pushed | fix, commit, push again; `exo check --e2e` reproduces it. `EXO_PUSH_E2E=0` only when the user asks, never for a red suite |
| `git ldf push` exits 1 with no `[EXO-PREPUSH]` line | network or ssh to the local tier's remote | the commit is safe; retry later |
| `git ldf push`: `chrome-exoskeleton framework missing` | the framework is not checked out on this machine | `dotfiles apply dotfiles_repo` (clones it), then `dotfiles apply chrome_exoskeleton` |
| `dotfiles healthcheck`: `chrome_exoskeleton` fails `duplicate_load` (two Chrome Exoskeleton cards, keys fire twice) | a card loaded before the manifest `key` existed (its ID came from its path), next to the keyed one | the user removes each card the detail's `remove=` names in `chrome://extensions`; never drive their Chrome |
| `exo`: `node not found` | personal machine without node, or `env.zsh` missing | stop and report; do not install node |
| `exo new`: `plugin name present in two roots` | the name exists in the other tier | `rm -r` the half-scaffold, `exo link`, pick another name or the other tier |

## Key locations

- Framework docs: `~/.config/chrome-exoskeleton/docs/{writing-a-plugin,development,testing,keybindings,richlink-handlers}.md`.
- Local-tier tracking rules for `share/chrome-exoskeleton/`: `~/.local/local-dotfiles.git/info/exclude` and its shared-tier template `~/.config/new-machine/local-dotfiles-exclude`; change one, change the other.
- Hooks: see the table above.
