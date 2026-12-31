# Contributing

## Setup

```sh
npm ci
```

Node 22 or later. All dev dependencies are pinned to exact versions.

## Develop

- **F5** (Run Extension) builds with source maps (`npm run build:dev`) and
  opens an Extension Development Host with this extension loaded.
- `npm run watch` rebuilds on change; reload the development host to pick it up.
- Logs: **Output → Kiro Chat** in the development host.

## Check

```sh
npm run compile   # type-check
npm run lint      # eslint, must report nothing
npm test          # unit tests (node --test), incl. a fake engine for AcpClient
```

CI runs these and `npm run package` on every push and pull request, and runs
the compile, lint and tests on Windows too. Before a release, also run the
manual checklist in [TEST.md](TEST.md) on a Mac without AVX, and its Windows
section on a Windows 11 machine.

Keep code that depends on the platform in a pure function that takes the
platform as a parameter (see `candidateCliPaths`, `terminalLaunch`,
`normalizePath` in `sessionList.ts`), so the Windows case can be tested on any
machine.

## Release

1. Update `version` in `package.json` and add an entry to `CHANGELOG.md`.
2. `npm run package` → `kiro-cli-chat-<version>.vsix`.
3. Install it (`code --install-extension kiro-cli-chat-<version>.vsix --force`)
   and run the manual checks.
4. Merge, then tag the merge commit `v<version>` and push the tag.
5. Create a GitHub release for the tag (`gh release create v<version>
   --verify-tag --notes-file <notes>`, or on github.com). That starts the
   **Publish** workflow (`.github/workflows/publish.yml`). It builds one
   `.vsix` at the tag, runs the checks, publishes that file to Open VSX
   (Kiro IDE, VSCodium, Cursor and other VS Code builds) and the VS Code
   Marketplace, then attaches it to the release. Both registries show the
   README and CHANGELOG from the `.vsix`.

   To retry, or to publish a tag whose commit has no `publish.yml`, run it
   by hand from `main`: `gh workflow run publish.yml --ref main -f
   tag=v<version>`. Both registries skip a version they already have.

### One-time setup

- **GitHub environment:** the repository has an environment named `publish`
  (Settings → Environments). Both publishing jobs run in it. It allows only
  `main` and `v*` tags to deploy.
- **Open VSX (trusted publishing, no token):** log in at
  <https://open-vsx.org> with GitHub, sign the Eclipse Foundation publisher
  agreement, and own the `SepiaGroup` namespace. In Settings → Trusted
  Publishers, add GitHub Actions for `SepiaGroup` / `kiro-chat`, workflow
  `publish.yml`, environment `publish`. Renaming the workflow file or the
  environment breaks it until you register again.
- **VS Code Marketplace (token):** the `SepiaGroup` publisher at
  <https://marketplace.visualstudio.com/manage>, and a Personal Access Token
  from Azure DevOps (organization "All accessible organizations", scope
  Marketplace → Manage) stored as the `publish` environment's `VSCE_PAT`
  secret: `gh secret set VSCE_PAT --env publish` (it asks for the value).
  The token expires; set a new one the same way.

### Publishing by hand

Only if the workflow can't be used. Publish the same `.vsix`, built at the
tagged commit with `git status` clean, to both registries:

- `npx vsce publish --packagePath kiro-cli-chat-<version>.vsix` (after
  `npx vsce login SepiaGroup`), or upload it in the Marketplace portal.
- `read -s OVSX_PAT && npx ovsx publish kiro-cli-chat-<version>.vsix -p
  "$OVSX_PAT"`, with an Open VSX access token from an owner of the namespace.

Keep tokens out of the repo and out of shell history.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the code is laid out
and [AGENTS.md](AGENTS.md) for the design rules and conventions (written for
AI coding agents, but they apply to everyone).
