# Changelog

The versions follow [semantic versioning](docs/library.md#versions). Until 1.0 a minor version may change the interface.

## 0.6.3 – not released yet

- **The tools run strictly one after another**, in the order the calls came, also when several come at once or wait
  for the same work. Calls with the same arguments that wait together do the work once and get the same result. A call
  that answered `busy` is not carried out later. When two edits of one post were planned before either was written, the
  second answers `plan-changed` and needs a new plan.
  The result of a slow upload or edit also stays available when another tool ran before it was asked for again.
- **The test draft of the setup needs an approved plan like every other draft.** The tool `setup` with `draft` prepares
  the article `pressdraft-test` and returns its plan (`test_plan` instead of `test_draft`); `upload_draft` writes it. A test
  article that was changed is kept and not planned by the setup. In a terminal, `init` shows the plan and asks; with
  `--yes` it writes nothing to the site. For programs: the result of `setUp` has `testPlan` when nobody could approve, and
  `testDraft` only after a yes. A site called a test site needs the same approvals as any other.
- **Git ignores the source material in the inbox too**, except the note `README.md` in it. **If your project is in git,
  run `setup` again:** it adds the missing lines to `.gitignore`, for the folder the profile names. Files git already
  tracks stay tracked and stay in its history; `git rm -r --cached inbox` takes them out of the next commit.
- **The guides say where your data goes:** the AI model reads the source material, the original images and the
  anonymization rules; anonymization protects what goes to the website. A sentence about the rules that suggested
  otherwise is corrected, and the note in a new inbox says it too.

## 0.6.2 – 2026-12-31

- **Half a login in the plugin settings no longer blocks the stored one.** With an application password but no account
  in the settings (or in the environment variables), the tools now use the login the setup stored for that site, and
  every result says so in `notice`. An account without a password gives way only to a stored login of the same account.
  Without a stored login the error says which half is there, which one is missing, that the settings go before the
  password store, and what to do; before, it only named a variable to set. The code stays `credentials-missing`.
- **The guides say what to do about a password the Claude app does not let you clear** (troubleshooting).
- **A GUID in the address of a support article of Microsoft is not reported** as possible private data: only at the end
  of the path on `support.microsoft.com` and `support.office.com`. In a query, in any other address (sign-in, admin
  centers, SharePoint) and in the text it is reported as before, and a value listed in the rules always counts.

## 0.6.1 – 2026-12-30

- **The name is written PressDraft** in the apps, the guides, the messages and on the approval page of WordPress. A new
  application password is therefore listed there as "PressDraft"; older ones keep the name "pressdraft" and work as
  before. Nothing to do after the update: the commands, the name of the plugin, the files, the items in the password
  store and the address of the repository stay `pressdraft`.

## 0.6.0 – 2026-12-29 (the first release on GitHub, with the package `pressdraft-0.6.0.mcpb`)

- **A package for Claude Desktop and NEXI Studio:** `npm run mcpb` builds `dist-mcpb/pressdraft-<version>.mcpb` from
  the bundled server and `mcpb/manifest.json`, the same bytes from the same sources. Two settings: the folder for
  articles (created when missing) and the address of the site; no field for a password, which NEXI Studio would refuse.
  The CI builds the package, validates the manifest with `@anthropic-ai/mcpb` and keeps it as an artifact. A test keeps
  the version and the tools of the manifest equal to those of the server.
- **Apps that end the server after every answer** (NEXI Studio, or `PRESSDRAFT_PER_ANSWER=1`): a call may take
  100 seconds instead of 45, and `working` asks for another call in the same answer. The approval in WordPress waits
  in a helper process of its own, which outlives the server; it keeps its port, its token and then the received
  password in a second item of the password store, `pressdraft:approval:<address>`, and the next `setup` checks the
  account and stores the password as before. Apps that keep the server (Claude Code, Codex, Claude Desktop) work as
  before.
- **An interrupted upload is never made twice:** before a new post or an image is sent, the state of the article
  notes it; the note goes when the answer comes. When the server ends in between, the next plan looks for the draft
  (by its slug) or the image (by its file name and time) in WordPress and takes it over; with several candidates it
  stops and asks; when nothing is found yet, it waits five minutes for WordPress to finish before anything is made
  again. A draft taken over counts as unedited only when WordPress has exactly what was sent (a fingerprint of the
  title, excerpt, content, terms, featured image and author is kept with the note); otherwise it is
  `edited-in-wordpress` and nothing is overwritten. An image taken over keeps an alt text or caption written in the
  media library meanwhile.
- **The folder for articles of the package** defaults to `pressdraft` in the home folder. Variables an app passes
  unfilled (NEXI Studio passes the default as it is written) are filled in; without a usable folder every tool ends
  with `project-not-set` and points to the settings of the app. The package never falls back to the folder the app
  runs in.
- **Files without an app that has files:** in the package, `read_file` (folders, text with its version, PNG and JPEG
  as images) and `write_article` (the article, its checklist or a script, a new article from a folder of the inbox,
  with a check after writing). Paths stay in the project: absolute paths, `..`, hidden and reserved names and links
  out of the project are refused; a file changed since it was read is not overwritten. Claude Code and Codex do not
  get these tools: they have files of their own.
- **The header of an article** takes lists as lines under their name (`categories:`, then `- News`), indented or
  not, quoted, with comments and empty lines, and text over several lines (`excerpt: >` or `|`). Every wrong line is
  named with its number and the right form; an article without a header gets a short header to copy. The check
  reports the problems of the header together with those of the body.
- **`write_article` after the file is written** always answers with success: the version, the material moved, and
  `check.ok: false` with all problems when the check finds some (also when the check itself fails). A version given for
  a file that does not exist is not used, and the answer says so. A refusal for a file changed meanwhile has the code
  `file-changed` and no longer shows the current version: the next step is to read the file again. The same call
  again with `inbox` after the material has moved is accepted. Found in a trial in NEXI Studio with a small local
  model.
- **The plan code in the text the user sees:** the summary of a plan ends with the line `Plan code: …`. For apps that
  end the server after every answer (they pass on to the next turn only the text of the answers), the next step asks
  the agent to copy that line into its answer, with the sentence the user approves with.
- **A plan code of the wrong form** (not 16 characters 0-9 and A-F; case and spaces do not count) is refused at once,
  before the site is asked, with `plan-code-invalid`: a code must never be invented. A code that does not match no longer
  shows the current one, which needs a new approval of the plan shown. Both for `upload_draft` and `edit_block`.
- **Reads at the same time:** independent reads of a plan, of an upload and of the setup run together, at most 5 at a
  time per site (pages of a list too); writes stay one after another. Measured on a slow test site: six reads one by one
  took about 108 s, at the same time about 4 s. The order of the plan, its code and which error wins stay as before.
- **`working` for apps that end the server** says that there is no result yet (no plan, nothing confirmed as written)
  and no longer that the work goes on. There an upload starts no write in the last quarter of a call (`time-short`: call
  again, the approval still holds), so that a write is not cut off and does not wait for the journal.
- **Missing tags** are named all at once, without "or allow new tags", which no tool offers: use existing tags, leave
  them out, or the user creates them in WordPress. After a write with tags the site does not have, the next step says
  that the plan will refuse them.
- **A first heading deeper than H2** is a warning with its line.
- **The plan warns when nobody has chosen the author** of new drafts and the account may make another user the author.
  An author saved with `setup`, the signed-in account too, ends the warning.
- In the package, the next steps of `list_articles` (with material in the inbox), `read_file` (source material) and
  a check with problems lead to `guide` and `list_terms`; the description of `text` has a header template.
  Refused file calls ask the model to correct what it can itself. `working` asks more firmly for the call before the
  answer ends.
- **`guide`** in the package: the workflow for a model without the skill, in topics, generated from the skill when the
  server is bundled, and the style guide and the rules of the site from the project.
- Where the project is fixed (Claude Code, the package), the tools leave out the argument `project`: 9 681 instead of
  11 480 characters of definitions; the package with its three tools has 12 104.
- The guides have sections for Claude Desktop and NEXI Studio; the list of what is tried in the ChatGPT app now has
  the installation from GitHub with the question for the author.

## 0.5.0 – 2026-12-27 (pushed to GitHub, no release)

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

## 0.4.0 – 2026-12-22 (pushed to GitHub, no release)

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

## 0.3.0 – 2026-12-19 (pushed to GitHub, no release)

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

## 0.2.0 – 2026-12-18 (pushed to GitHub, no release)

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

## 0.1.0 – 2026-12-18 (pushed to GitHub, no release)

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
