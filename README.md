# Lodestone

**Lodestone for Git** is a desktop client for [Gitea](https://about.gitea.com/),
[Forgejo](https://forgejo.org/), [GitHub](https://github.com/) and other Git
hosts, forked from [GitHub Desktop](https://github.com/desktop/desktop). It is
an open-source [Electron](https://www.electronjs.org/) app written in
[TypeScript](https://www.typescriptlang.org) and [React](https://reactjs.org/).

No provider is the default. You give it an address, it works out what runs
there, and the sign-in and the wording follow from the answer.

Forked from GitHub Desktop 3.6.5-beta1.

> Lodestone is an independent project. It is not affiliated with, endorsed by or
> supported by Gitea Ltd, the Forgejo project or GitHub, Inc. Gitea, Forgejo,
> GitHub and Git are trademarks of their respective owners and are used here
> only to say what this software works with.

## What it does

Everything GitHub Desktop does against a GitHub repository, Lodestone does
against a repository on any supported host:

- browse, clone, and create repositories
- commit, push, pull, fetch, and manage branches
- open, view, and check out pull requests
- see issues and CI state from commit statuses
- resolve conflicts, stash, rebase, cherry-pick, squash

## Installing

Download `LodestoneSetup-x64.exe` (or the `.msi`) from the
[releases](https://github.com/Celestial0579/Lodestone/releases). Windows x64 is
the only platform with published builds.

**The builds are not signed.** Windows warns before the setup runs: either
"Open File - Security Warning", because it cannot verify the publisher, or
SmartScreen, where you choose *More info* and then *Run anyway*. Which one you
see depends on the machine.

Without a signature, the warning cannot tell you whether the file is the one
published here. The checksums can: each release lists the SHA-256 sum of every
file it carries, in its notes and in `SHA256SUMS.txt`. Compare before running
the setup, for example in PowerShell:

```powershell
Get-FileHash .\LodestoneSetup-x64.exe -Algorithm SHA256
```

## Signing in

Enter the address of your instance — `https://git.example.com`,
`https://codeberg.org`, `https://github.com`, whatever you use. Lodestone probes
it to find out what is running and where its API lives, then offers the sign-in
that instance supports.

### With a personal access token

This works everywhere and needs nothing set up on the server, so it is what is
offered by default.

1. Go to **Settings -> Applications -> Generate New Token** on Gitea or Forgejo,
   or **Settings -> Developer settings -> Personal access tokens** on GitHub.
2. Give it these scopes:
   `write:user`, `write:repository`, `read:issue`, `write:organization`

   `write:organization` rather than `read:` matters on Gitea and Forgejo: they
   derive the required scope level from the HTTP method, and publishing a
   repository into an organisation is a POST under `/orgs/{org}`.
3. Paste it into Lodestone.

### With your browser, including single sign-on

If your instance authenticates through an identity provider — Keycloak, Entra,
an OIDC or SAML gateway — you can sign in the way you always do, in the browser,
and Lodestone never sees a password.

This needs an OAuth application registered on the instance, which is an
administrator task done once:

1. On the instance, under **Settings -> Applications -> OAuth2 Applications**
   (or **Settings -> Developer settings -> OAuth Apps** on GitHub), create an
   application with the redirect URI `x-lodestone-client://oauth`. Leave
   *confidential client* unticked: a desktop application cannot keep a secret.
2. In Lodestone's sign-in dialog, follow **Signing in through single sign-on?**
   and paste the client ID.

The client ID is not a secret. Lodestone proves itself with
[PKCE](https://datatracker.ietf.org/doc/html/rfc7636) instead, generating a
fresh verifier for every sign-in.

Gitea and Forgejo issue access tokens that expire — an hour by default — and a
refresh token alongside. Lodestone renews in the background when a request
comes back unauthorised, so a browser sign-in lasts as long as the refresh
token does. Both are kept in the credential store your operating system
provides, and both are deleted when you sign out.

Plain `http://` is accepted for `localhost` only. Everywhere else TLS is
required, because the token is sent to that host.

## Updates

By default Lodestone checks **this project's own repository**,
<https://github.com/Celestial0579/Lodestone>, for new releases, and nothing
else. That is one request to `api.github.com` on startup, asking for the latest
release tag. If the answer is that there is none, a second request to the same
host asks whether the repository exists, so that a repository with nothing
published is not mistaken for a wrong address. No identifying information is
sent with either beyond what any HTTP request carries.

To check somewhere else — your own mirror, or a fork you build yourself — open
**Options -> Advanced -> Updates** (**Settings** on macOS) and enter that
repository, e.g.
`https://git.example.com/team/lodestone`. Any host works. **Clear the field to
turn update checks off entirely**, and nothing is contacted at all.

On Windows, Lodestone updates itself from that repository, the way GitHub
Desktop does. When the check finds a newer release, the app downloads its full
package (`Lodestone-<version>-full.nupkg`) and `SHA256SUMS.txt` in the
background. The package goes to Squirrel only if its SHA-256 is the one that
file lists for it. The main window then offers **Restart to update**. Every
download goes over HTTPS, only from the host of that repository (for
github.com also from GitHub's asset storage), without the credentials of your
accounts. It lands in a fresh folder under `%LOCALAPPDATA%\Lodestone\updates`
and is removed once Squirrel is done with it. A release without these two
files, a download redirected elsewhere and a package that does not match its
sum are refused. Nothing is installed then, and the main window and the About
dialog say why. If a host just did not answer, the app goes on running as before
and tries again at the next check, every four hours or when you choose **Check for
Updates**. If the release itself did not check out, do not install it by hand
unless you know why.

For a repository on github.com, the package also needs GitHub's build
attestation: a signed record, kept in the public log of Sigstore, that the
release workflow of that repository built this very file from its `main` branch.
Without one the update is refused, and it is not installed as long as that cannot
be checked. For this the app
asks `api.github.com` for the attestation and `tuf-repo-cdn.sigstore.dev` for
Sigstore's current keys. The keys are fetched without the proxy settings of your
system, so where only a proxy leads to the internet, update by hand.

The builds are unsigned. On any other host the sum protects against a corrupted
or swapped download, not against someone who can publish releases in the
repository you chose. Only enter a repository whose releases you trust. A fork on
github.com updates itself only if its own `release-windows.yml` attests its
releases. Prereleases are not
offered as updates. If the repository is private, the account you are signed
in to on that same instance is used to read it. The download then fails, and
the update has to be made by hand.

The About dialog says what the last check came to: that you have the latest
version, that the repository has no published release - which is also what it
says while the only releases are prereleases - or why the check failed.

If you run a Squirrel-compatible update feed, set `LODESTONE_UPDATES_URL` at
build time to use the built-in auto updater instead.

Builds up to and including v1.0.0-beta.2 were published from
`git.firestrike.de`, which has been retired, and they still ask there. They
will not hear of a newer release on their own: install the new release by hand
from <https://github.com/Celestial0579/Lodestone/releases>, or enter
`https://github.com/Celestial0579/Lodestone` under **Options -> Advanced ->
Updates**. Newer builds treat a stored `git.firestrike.de` address as the
GitHub one.

## Uninstalling

On Windows, uninstalling removes the app, its shortcuts, its `bin` folder from
your PATH, its registration as the handler of `x-lodestone-…` links, and what
it kept in the Windows credential store: the access tokens of the accounts you
were signed in to, and any other password it had stored for a Git host. An
installation made afterwards starts signed out.

What stays is yours to keep or to delete: your repositories, and
`%APPDATA%\Lodestone`, which holds the settings, the list of repositories and
the logs. The installer itself leaves a few files in `%LOCALAPPDATA%\Lodestone`.

## What was removed

The GitHub-specific parts of the upstream app are gone or inert:

- **Usage reporting.** Measures are still counted locally because in-app
  features read them, but nothing is ever sent anywhere.
- **Copilot, check runs, rulesets, secret scanning push protection, Alive.**
  These are GitHub-only APIs with no equivalent elsewhere. Against a host that
  does not have them their endpoints are answered locally, so callers degrade
  rather than error, and CI state comes from commit statuses instead.
- **The GitHub changelog feed.**

## How more than one provider is supported

The app still calls the GitHub-shaped endpoints it was written against.
[`app/src/lib/forges`](app/src/lib/forges) works out which dialect an endpoint
speaks and picks an adapter; GitHub and GitHub Enterprise pass straight through.
For Gitea and Forgejo a translation layer under
[`app/src/lib/gitea`](app/src/lib/gitea) sits beneath the HTTP request function
and does three things:

1. rewrites request paths and query strings to their Gitea equivalents
   (`per_page` to `limit`, `mentionables/users` to `assignees`, `meta` to
   `version`, and so on)
2. answers GitHub-only endpoints locally instead of hitting the server
3. reshapes response payloads into the shape the caller expects (Gitea has no
   `pushed_at`, and calls a user's display name `full_name`)

Keeping the translation in one place means changes from upstream GitHub Desktop
can be merged without conflicting with it, and that adding another provider is a
matter of adding an adapter rather than touching call sites.

## Artwork

The application icons, the installer splash, the title bar mark and the theme
previews are drawn in this repository from `app/static/logos/lodestone-mark.svg`
— a compass needle, for the stone that pointed north before the compass existed.
The colours are the Firestrike palette: ember on steel, with the spark for the
bearing ring.

`script/generate-icons.mjs` produces every size, both release channels, the
macOS icon bundle and the installer GIF from that one file:

```sh
npx electron script/generate-icons.mjs
```

It runs under Electron because nothing in the dependency tree can rasterise an
SVG: Chromium draws it and the script packs the container formats itself. The
bearing ring is dropped below 48px, where it would turn to mush.

Development builds get an ember tile instead of steel, so a dev build and a
release build are distinguishable in the taskbar.

## Building

The toolchain is unchanged from upstream, see
[setup instructions](docs/contributing/setup.md).

```sh
npm ci
npm run build:dev
npm start
```

Building the native vendor modules requires the Visual Studio build tools on
Windows; without them `npm run test:unit` cannot load `windows-argv-parser` and the
whole suite fails before running. The Gitea translation layer has its own tests,
which need none of that:

```sh
node script/test.mjs app/test/unit/gitea
```

## License

**[MIT](LICENSE)**

The copyright for the original GitHub Desktop code remains with GitHub, Inc.
See [LICENSE](LICENSE).
