# Changelog

The versions follow [semantic versioning](docs/library.md#versions). Until 1.0 a minor version may change the interface.

## 0.5.0 – not released yet

- **A plugin for Codex** (the ChatGPT app): `plugin/.codex-plugin/plugin.json` with its own server configuration
  `plugin/.codex-mcp.json` (no `${user_config}`, which Codex does not fill in) and the marketplace
  `.agents/plugins/marketplace.json`. Claude Code is unchanged; the server, the skill and the version are shared, and a
  test keeps the versions of package.json and both manifests equal.
- **The folder of the project per call:** the argument `project` in every tool, the working folder Codex sends with
  a call, MCP roots, then the start folder unless it is the plugin's. Claude Code keeps `CLAUDE_PROJECT_DIR`, and an
  argument cannot change it. Relative paths, missing folders, the plugin, the home folder and the root of a drive are
  refused. The plan code contains the folder of the article.
- **Slow sites:** a call answers within 45 seconds; longer work goes on and the answer is `working`; the same call
  again gets the result, another call meanwhile `busy`. The profile is written only when the site is read whole, and
  an upload is never started twice.
- **Advice for every app:** messages about settings forms and restarts of Claude Code are given to Claude Code only;
  other clients are told to call `setup` with the address. The skill took over the rules of the agent `editor`
  (stop at a refusal, `working`, `project`, images nobody looked at) and names no tool of one app; the agent stays
  for Claude Code.
- **The author of new drafts is asked for:** when nobody has chosen one (neither the settings nor the profile), the
  account may set another author and the site has more than one, `setup` returns the authors and its next step asks
  the user. A second `setup` with only `author` writes it to the profile without reading the site again. The
  signed-in account is a valid answer and is then not asked for again; the plugin settings keep winning. An account
  that may not set another author is told that the author is changed in WordPress.
- **Every plan names the author,** also when it is the signed-in account ("no other author is set"); for an existing
  draft it says whether the upload keeps its author (as set in WordPress) or changes it, and from whom.
- **A read without an answer** (e.g. `GET /wp/v2/users/me` during the setup) now says that nothing was changed and
  to call the same tool again; only a tool that may have written asks for a new plan.
- Tried in the ChatGPT app on Windows; the guides lead with the installation in the app and say that its AI reviewer
  may approve tools without asking, so the plan in the conversation is the approval that counts.

## 0.4.0 – not released yet

- **The password without copying:** without a password in the settings or the environment, `setup` opens the
  approval page of the site in the default browser and waits about half a minute; the call returns
  `awaiting-approval`, and the next call goes on. WordPress 7.0 and later send the password to a one-time receiver on
  `127.0.0.1` (random port, random token, one password, 30 minutes); for older versions the receiver offers a form for
  a password copied by hand. An administrator account is refused, and the password it was given is revoked at once.
- **The password store of the system:** the approved password is kept in Windows Credential Manager, the macOS keychain
  or the Secret Service on Linux, as the item `pressdraft:<address of the site>`, handed over through stdin and never
  as a command line argument. All tools read it from there. Order: plugin settings, environment variables, password
  store. `PRESSDRAFT_PASSWORD_STORE=off` switches the store off. This works without the settings form of an app.
- **A slow site does not lose the approval:** the received password is kept in the memory of the server until the
  account is checked, and stored right after the check, before the site is read. A timeout, a network error or an
  error of the server ends the call with `password-kept` or `password-stored`, and the next call of `setup` goes on
  without a new approval; a password WordPress does not accept is dropped (`password-invalid`). When the approval
  took long, the site is read in the next call, so that a call stays within about a minute. The page in the browser
  says that the password was received, not that it was stored, and a new approval warns that an unused password
  "pressdraft" may be left in WordPress, with the link to revoke it.
- **The tool `forget_password`** deletes the stored password of a site.
- **Plugin settings:** the account and the application password of the main site are optional; only the address is
  required. Claude Code starts the MCP server of a plugin only when every required field is filled in (an empty
  optional field reaches the server as an empty string), so the address is all the user enters in Claude.

## 0.3.0 – not released yet

- **Anonymization of images in the plugin:** the new tool `redact_image` covers areas of a PNG or JPEG image with a
  solid colour, can crop and shrink it, and writes the copy without metadata to `images/` of the article. It never
  changes the original and writes nothing to WordPress. Nothing has to be installed: the code is plain JavaScript in
  the bundle (pngjs, jpeg-js). WebP, GIF and HEIC are refused with advice. The skill uses it for every image.
- **The setup creates the folders** `inbox/`, `articles/` and `published/` (or those of `folders`), a short README in
  the inbox in the language of the profile, and a `.gitignore` with `**/source/` and the anonymization rules. It
  changes no file that exists; an existing `.gitignore` only gets the missing lines, and the setup says which.
- **A direct link to the application password:** when the password is missing, the setup reads from the site where
  WordPress lets a signed-in user approve a new application password and gives the link with the name of the tool
  filled in; it says so when the site does not offer application passwords at all.
- **Guides for new users:** [docs/getting-started.md](docs/getting-started.md) and, in Czech,
  [docs/zaciname.md](docs/zaciname.md), from the installation to the published article. The README is short; the
  library for programmers is described in [docs/library.md](docs/library.md).

## 0.2.0 – not released yet

- **Required plugin settings for the main site:** address, account and application password. Claude Code in a terminal
  asks for them at a new installation; the Claude desktop app marks the plugin **Needs setup** in Settings → Plugins
  instead. The settings are now called `main_*` and `test_*`; the former `production_*` fields are gone.
  **An update from 0.1.0 does not ask:** open the settings yourself and fill in the new fields.
- **The settings belong to a target by its address**, not by the name `production`: a target called `produkce` or
  `blog` gets them too. The test fields belong to the target at the test address, or to a test site on this computer.
- **Author of new drafts** in the plugin settings, for the main site and the test site. It wins over the variable
  `PRESSDRAFT_<TARGET>_AUTHOR` (new), which wins over `author` in the profile. The plan names the author and refuses one
  that does not exist; with the role Author the plan skips it with a warning, also in the setup.
- Messages and documentation explain the choice between the roles Editor and Author.
- Shorter installation: one command in Claude Code 2.1.275 or later.

## 0.1.0 – not released yet

The first version.

- **Converter:** Markdown to core Gutenberg blocks, with callouts, tabs, accordions and details. Blocks the site does
  not have are replaced.
- **Workflow:** check, plan with a code, upload as a draft, edit of a single block. Edits made in WordPress are
  recognized and kept.
- **Profile** of one or more sites with a JSON schema, and a setup that connects a site and writes it.
- **Checks:** private data in text and scripts, length of the title, required sections, open tasks, scripts from a
  library.
- **Plugin for Claude Code:** MCP server with eight tools, the skill `article`, the agent `editor`, and a marketplace in
  the repository.
- Messages in English and Czech.
- Tested with WordPress 6.2, 6.8 and 7.1.
