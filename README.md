# pressdraft

Write articles in Markdown and store them as **drafts** on your own WordPress site, with Claude Code or from your own
program. Before every write you see a plan and approve it. Nothing is ever published: you do that in WordPress.

> **Status: early development**, version 0.2.0. Tested with WordPress 6.2, 6.8 and 7.1 on Windows. Nothing is
> published to npm yet.

What you get:

- a **plugin for Claude Code** with an MCP server, the skill `/pressdraft:article` (from source material to a draft) and
  the agent `pressdraft:editor`,
- a **library** for Node.js without dependencies, and a small command line program for the setup of a site.

## Install the plugin

You need Claude Code and **Node.js 22 or newer** on the `PATH`. The server is a single file in the plugin; nothing else
is installed.

In Claude Code 2.1.275 or later, one command:

```
/plugin install pressdraft --marketplace Vector-Vision/pressdraft
```

In older versions, two:

```
/plugin marketplace add Vector-Vision/pressdraft
/plugin install pressdraft@pressdraft
```

In the Claude app you can also add it with **+** → **Add plugins**. The installation asks for the required settings
below. To try it from a copy on your disk: `claude --plugin-dir ./plugin`.

## Connect your site

1. **Choose the account that uploads.** A WordPress account of its own for the tool is best, because its application
   password can be revoked alone.

   | Role of the account | Author of new drafts | Risk |
   |---|---|---|
   | **Editor** | the user in the author field, set automatically | the account may also edit the posts of others |
   | **Author** | always the account itself; the plan skips the author field with a warning, and you set the author in WordPress | safer: the account can change only its own posts |

   Never use an administrator.

2. In WordPress, signed in as that account, open **Users > Profile > Application Passwords**, enter a name such as
   "pressdraft" and add it. It works for programs only (REST API and XML-RPC), not for signing in to the
   administration, and you can revoke it at any time. The password you sign in with is not needed. Application
   passwords need https, except on a local site.
3. **Fill in the plugin settings.**
   - **Claude app (desktop):** the installation opens no form. Open **Settings → Plugins → pressdraft → Settings**
     (marked **Needs setup**), fill in the fields and click **Save**. New sessions use the values.
   - **Claude Code in a terminal:** `/plugin install` asks for the required fields. Later you find them in `/plugin` →
     **Installed** → pressdraft → **Configure options**, or with `/plugin configure pressdraft@pressdraft`.
     **Restart Claude Code after a change.**
   - **An update from 0.1.0** asks for nothing: open the settings yourself and fill in the new fields.

   | Field | Required | Meaning |
   |---|---|---|
   | Main site: address | yes | your site, e.g. `https://blog.example.org`; the password is sent to this address only |
   | Main site: account for the upload | yes | user name of the account from step 1 |
   | Main site: application password | yes | from step 2; stored as a secret |
   | Main site: author of new drafts | no | slug of an existing WordPress user who should be the author |
   | Test site: address, account, application password, author | no | the same for a test site |

   **Which target gets which fields.** The address decides, not the name of the target: the main fields belong to every
   target in your profile whose address is the main site, so a target may be called `production`, `produkce` or
   `blog`. The test fields belong to the target at the test address or, when that field is empty, to a target marked
   as a test site on this computer. If your profile has more sites than these two, set the variables
   `PRESSDRAFT_<TARGET>_SITE`, `_USER`, `_PASSWORD` and `_AUTHOR` for each of the others before you start Claude Code,
   e.g. `PRESSDRAFT_MY_BLOG_USER` for the target `my-blog`.

   **The author** comes from the plugin settings, else from the variable `PRESSDRAFT_<TARGET>_AUTHOR`, else from
   `author` of the target in the profile. A plan names the author; it refuses a user that does not exist on the site.
4. Start Claude Code **in the folder of your project** and say, for example, "Set up my WordPress site with pressdraft".
   The setup reads the categories, tags, authors and blocks of the site, says what the role of the account means for the
   author, and writes three files: the profile `pressdraft.config.json`, a style guide and anonymization rules. Fill in
   the last two before the first article.

## Write an article

Put your notes, scripts and screenshots into `inbox/<topic>/` and ask Claude to write an article about them. The skill
goes through the outline, the text following your style guide, anonymization, the check, the plan and the upload as a
draft. After that, proofread and publish the article in WordPress.

| Tool of the server | What it does | Writes |
|---|---|---|
| `setup` | connects a site, writes or refreshes the profile | files in the project; a test draft only when asked to, on a test site |
| `check_connection` | account, role and rights | – |
| `list_terms` | existing categories and tags | the profile |
| `list_articles` | articles and source material in the project | – |
| `check_article` | checks an article without the site | – |
| `plan_upload` | shows what the upload would change, gives a plan code | – |
| `upload_draft` | stores the article as a draft; needs the plan code | WordPress |
| `edit_block` | changes one block of a post; needs a plan code as well | WordPress |

The server works in other programs that speak MCP too:
`node plugin/server/pressdraft-mcp.mjs --project <folder of your project>`, with the environment variables above.

## The profile

`pressdraft.config.json` describes one or more sites. Its format is in
[`schema/pressdraft.config.schema.json`](schema/pressdraft.config.schema.json).

| Setting | Meaning |
|---|---|
| `language` | language of messages, `en` (default) or `cs` |
| `styleguide`, `anonymization` | paths to your style guide and anonymization rules |
| `checks` | `titleMaxLength` (70), `requiredSections`, `checklist` |
| `folders` | `inbox`, `drafts`, `published`: where the articles are; by default `inbox/`, `articles/`, `published/` |
| `scriptLibrary` | optional: a section of the article must contain a script from a folder unchanged |
| `callouts` | labels and CSS classes of the callouts; the styles themselves belong to your theme |
| `targets.<name>` | `url`, `restPath`, `test`, `author`, `approver`, `featuredImages` |
| `targets.<name>.cache`, `.capabilities` | what the setup read from the site; run it again to refresh them |

A profile with a password is refused. Writing drafts only, the approval of plans and the protection of edits made
in WordPress cannot be switched off there. The cache contains the names of the authors of the site; think of that
before you publish the file.

Keep the anonymization rules and your source material out of git once they contain real data.

## What is guaranteed, and what is not

**Guaranteed by the code:**

- Posts are created and updated with the status `draft` only. A published, scheduled or private post is never overwritten
  as a whole.
- An upload or an edit needs the code of the current plan. If the article or the post has changed since the plan, nothing
  is written.
- An edit made in WordPress is never overwritten by the plugin; there is no option for it. The plan shows the
  differences.
- Media IDs and addresses are those WordPress returned. Categories must exist, and the plugin creates no tags.
- The password is used for one site only, and does not appear in answers, errors or files of the project.

**Not guaranteed:**

- The code cannot tell whether a person has approved a plan. Claude is told to ask, and Claude Code asks for permission
  before a tool runs. Do not switch that prompt off for `upload_draft` and `edit_block`.
- The edit of a block in a published post is public at once.
- The scan for private data knows only what its rules describe, and **it does not look into images**.
- WordPress filters the HTML of an Author (an Editor on a single site is not filtered). The blocks of this tool get through, with one known exception: a label of a tab
  with angle brackets, e.g. `List<T>`, loses them in the settings of the block. Every upload compares the result and
  reports what was stored differently. More important: **when an Author edits one block, WordPress filters the whole
  post**, so an iframe or a script that an administrator put into another block gets lost. The plan warns about it; let an
  Editor or an administrator make such a change.
- Plugins of your site can change or refuse what is stored.

More about passwords and risks is in [SECURITY.md](SECURITY.md). The software comes **without any warranty**, see the
[license](LICENSE). Try it on a test site first, and have a backup of your site.

## Supported Markdown

| Markdown | Block |
|---|---|
| `##`, `###`, `####` | heading; every H2 gets a separator in front of it |
| paragraphs, two trailing spaces = line break | paragraph |
| `-`, `*`, `1.` with one level of nesting | list |
| fenced code, language required | code with the class `language-…` |
| `![alt](path "caption")` on its own line | image, centred, linked to the original |
| tables with a header row | table |
| `> text` | quote |
| `> [!TIP]`, `> [!NOTE]`, `> [!WARNING]` | callout: a group with a CSS class |
| `---` | separator |
| `:::details Title` … `:::` | details |
| `:::tabs`, `::tab Name` … `:::` | tabs (needs a WordPress version with the core tabs block) |
| `:::accordion`, `::item Question` … `:::` | accordion (needs a WordPress version with the core accordion block) |
| `**bold**`, `*italic*`, `` `code` ``, `[text](url)` | inline formatting |

### Sites without the newer blocks

`detectBlocks` asks the site which blocks it has, and the setup stores the answer. Where a block is missing, the
converter replaces it and the plan says so:

| In Markdown | Site without the block |
|---|---|
| `:::tabs` | a heading for every tab, followed by its content |
| `:::accordion` | one details block for every item; without details, headings |
| `:::details` | a heading followed by the content |

When the site does not tell its blocks, they count as unknown: the tool does not guess from the version of
WordPress, and uses the replacements. `convert` without the option `blocks` takes everything as available.

### What is refused

HTML comments are removed. Raw HTML, H1, images missing from the media map and anything else outside the
syntax are errors: the converter never invents media IDs or URLs.

The labels of callouts are Czech by default; pass `options.callouts` to set your own labels and classes.

## The library

Not on npm yet: build it with `npm ci` and `npm run build`.

### Setting up a site from a terminal

```sh
node dist/cli.js init      # npx pressdraft init, once it is on npm
```

It asks for the address of the site and a short name for it and does the same as the tool `setup`. It never asks for a
password: it says which environment variables to set, and stops until they are there. `--help` lists the options,
`setUp` is the same thing as a function. With `PRESSDRAFT_<TARGET>_SITE` the password is tied to one site here too.

```js
import { checkArticle, checkOptions, loadProfile, openTarget } from 'pressdraft';

const profile = await loadProfile('.');
const check = await checkArticle('articles/stations', await checkOptions(profile, 'my-blog')); // works offline
const target = await openTarget(profile, 'my-blog'); // for planUpload and uploadDraft
```

### Converting Markdown

```js
import { convert } from 'pressdraft';

const content = convert('## Hello\n\n![A chart](images/chart.webp "Fig. 1")', {
  // ID and URL as returned by WordPress when the image was uploaded
  'images/chart.webp': { id: 101, url: 'https://example.invalid/chart.webp' },
});
```

`convert(markdown, media, options)` returns the post content, or throws a `ConvertError` with a stable
`code` and the `line` of the problem.

### Connecting to WordPress

```js
import { credentialsFromEnv, listCategories, whoami, WpClient } from 'pressdraft';

const client = new WpClient({
  url: 'https://blog.example.invalid',
  credentials: credentialsFromEnv('my-blog'), // PRESSDRAFT_MY_BLOG_USER and PRESSDRAFT_MY_BLOG_PASSWORD
});
console.log(await whoami(client)); // user, roles, rights, REST path, WordPress version
console.log(await listCategories(client));
```

- **Credentials** come only from environment variables. The password must be an *application password*
  (WordPress: Users > Profile > Application Passwords), not the login password. The package never reads or
  writes a password file, and the password does not appear in errors or when objects are printed. The
  keychain of the operating system is not supported yet.
- **REST path:** the client tries `/wp-json/` and falls back to `?rest_route=`, which works without pretty
  permalinks too. It sends no password until the site has answered like WordPress (unless you set `restPath` yourself).
- **Safety:** a password is sent over `https://` only, except to this computer. Redirects are not followed, so use
  the final address of the site. Requests are not retried: after a timeout, a post may exist already.
- **Errors** are `WpError` objects with a stable `code`, the HTTP `status` and the `wpCode` / `wpMessage` of
  WordPress.

This low-level client can do whatever the role of the user allows, including publishing and deleting. The
workflow below uses it to write drafts only. Give the tool an account with a limited role all the same.

### Articles

An article is a folder with `article.md` and its images:

```markdown
---
title: "Reading the weather stations"
slug: reading-weather-stations
excerpt: "How to read the stations and what the values mean."
categories: [Weather]            # existing categories only
tags: [stations, "wind, rain"]
featured_image: auto             # auto | media ID | file in the folder (then also featured_image_alt)
status: draft                    # nothing else is accepted
---

The text in Markdown.
```

```js
import { planUpload, uploadDraft } from 'pressdraft';

const target = { name: 'my-blog', client }; // or openTarget(profile, 'my-blog')
const plan = await planUpload(target, 'articles/stations'); // writes nothing
// Show the plan to a person. When they approve it:
await uploadDraft(target, 'articles/stations', plan.code);
```

- **Drafts only.** No other status is ever sent. A published, scheduled or private post is never overwritten as a
  whole; the result of its plan is `published`.
- **The plan code** identifies everything the upload would write. The upload makes the plan again and writes nothing
  when the code differs, because the article or the post has changed.
- **Edits made in WordPress are fine.** When somebody edits the draft there, e.g. the final proofreading, that version
  counts: the result is `edited-in-wordpress`, with the differences block by block, and nothing is uploaded. Once
  the article contains the edit, the plan says `unchanged` and the upload just records it. The option `overwrite`
  discards the edit instead; offer it only to a person who asks for exactly that.
- **Running it again** updates the same post and uploads only new and changed images. The file `pressdraft.json` in
  the folder of the article remembers the IDs WordPress returned. Keep it: without it the tool does not know the post.
- **Private data** is looked for in the article and in its folders `scripts` and `skripty`. A value listed in the
  anonymization rules stops the upload; something that only looks like private data, e.g. an e-mail address, is a
  warning. Reports give the line, never the value. Nothing is replaced for you, and **images are not checked**.
- **Categories** must exist. New tags are created only with `createTags`, and the plan lists them.

`planBlockEdit` and `applyBlockEdit` change a single top-level block, also in a published post. They start from the
current content in WordPress and keep every other block byte for byte. Make the same change in the article as well:
after a block edit of a draft that nobody edited in WordPress, the next upload puts the text of the article back.

Messages are `Message` objects: `String(message)` is English, `message.in('cs')` Czech. `describePlan` and
`describeUpload` write a whole plan or result as text. Errors have an English `message`; `localize(error, 'cs')`
translates it. Use the stable `code` in programs.

#### Older Czech format

The header fields `titulek`, `perex`, `kategorie`, `stitky`, `nahled`, `nahled_alt`, `stav` and `datum` work as
aliases of the English ones, and `clanek.md` is accepted instead of `article.md`. Such an article keeps its state in
`publikace.json` with the field names `nahrano` and `korektura`, so older tools can go on working with it. The older
Czech site configuration and the Czech names in the anonymization rules are read too. No migration is needed. To switch to the new format, rename both files and these two fields (to `uploaded` and
`wordpress_edit`).

## Development

Needs Node.js 22 or newer.

```sh
npm ci
npm test
npm run scan
npm run bundle        # builds plugin/server/pressdraft-mcp.mjs; commit the result
npm run bundle:check
```

The integration tests are skipped unless `PRESSDRAFT_TEST_URL`, `PRESSDRAFT_TEST_USER` and
`PRESSDRAFT_TEST_PASSWORD` are set. They accept only a WordPress on this computer, where they create drafts and
images, publish one of the posts, and delete them all. Run them as an Author, and on an older WordPress too.

The MCP server is in `src/mcp`, its bundle in `plugin/server`. The bundle is committed, because an installed plugin gets no
`npm install`; the CI fails when it does not match the source. `claude plugin validate .` checks the marketplace and
`claude plugin validate plugin` the plugin.

The profile schema has one source, `src/profile/schema.ts`; `npm run schema` writes the JSON copy. Every text a user
can see is in `src/messages`, in both languages.

`npm run scan` fails when a file or a commit contains private data (e-mail and IP addresses, real URLs, local
paths). List your own private words in `.private-denylist`, one per line; git ignores that file.

`test/fixtures/expected-blocks.html` and the `expected` values in `edge-cases.json` come from the reference
converter that this package is a port of. Do not edit them by hand or regenerate them from this package. The one
difference made on purpose, the escaping of `<`, `>` and `--` in block attributes, is named in the test.

### Versions

`package.json` and `plugin/.claude-plugin/plugin.json` have the same version; the bundle check compares them. Claude Code
offers an update only when the version changes. Until 1.0 a minor version may change the interface. What changed is in the
[changelog](CHANGELOG.md).

## License

[MIT](LICENSE)

This project is not affiliated with or endorsed by the WordPress Foundation.
