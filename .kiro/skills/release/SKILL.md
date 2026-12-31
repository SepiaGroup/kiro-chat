---
name: release
description: Release a new version of the extension (version bump, changelog, package, tag, GitHub release, publish to the VS Code Marketplace and Open VSX through the Publish workflow). Use when the user asks to cut, prepare or publish a release.
---

# Release

The steps are in [CONTRIBUTING.md](../../../CONTRIBUTING.md#release). For an
agent:

1. On a `release/<version>` branch: bump `version` in `package.json` (and
   `package-lock.json`, via `npm version <x.y.z> --no-git-tag-version`). Use
   semver: fixes → patch, features → minor.
2. In CHANGELOG.md, turn "Unreleased" into the version and today's date, and
   check that every merged PR since the last tag is covered
   (`git log --oneline v<last>..main`). If the store text should change, it is
   `description` and `keywords` in `package.json` and the top of README.md.
3. `npm run compile`, `npm run lint`, `npm test`, `npm run package`, then
   install the `.vsix` and ask the user to run the TEST.md checklist.
4. Open the PR. After the user merges it, tag the merge commit:
   `git tag v<version> && git push origin v<version>` (only when asked).
5. Publish (only when asked) by creating the GitHub release. That starts
   `.github/workflows/publish.yml`, which builds one `.vsix` at the tag,
   publishes it to Open VSX and the VS Code Marketplace, and attaches it to
   the release. You need no tokens:
   - `gh release create v<version> --verify-tag --title "Kiro CLI Chat <version>" --notes-file <notes>`.
     Write short notes from the CHANGELOG entry (highlights, behavior changes
     on update, a link to CHANGELOG.md at the tag). Don't attach a `.vsix`;
     the workflow does. Put the notes file in `/tmp` and delete it after.
   - Watch it: `gh run list --workflow publish.yml --limit 1`, then
     `gh run watch <id> --exit-status`. Report what each registry got.
   - Check the result: `curl -s https://open-vsx.org/api/SepiaGroup/kiro-cli-chat/latest`
     shows the new `version`; the Marketplace can take a few minutes to show it.
   - To retry, or for a tag whose commit has no `publish.yml`:
     `gh workflow run publish.yml --ref main -f tag=v<version>`. Both
     registries skip a version they already have.
6. If the workflow fails:
   - Open VSX "No trusted publisher matches the presented token": the
     registration on open-vsx.org (Settings → Trusted Publishers) must be
     `SepiaGroup` / `kiro-chat` / `publish.yml` / environment `publish`. Ask
     the user to check it. Don't rename the workflow file or the environment.
   - Marketplace 401 or "no VSCE_PAT secret": the Azure DevOps token expired or
     is missing. Ask the user to make a new one (Marketplace → Manage scope)
     and run `gh secret set VSCE_PAT --env publish`. Never ask them to paste a
     token into the chat.
   - Only as a last resort, give the user the manual commands from
     CONTRIBUTING.md.
