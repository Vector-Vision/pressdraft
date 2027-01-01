# PressDraft for programmers

The Node.js library, the command line program, the MCP server outside Claude Code, and the development of PressDraft.
To use the plugin, read [getting started](getting-started.md).

## The library

For Node.js 22 or newer, **without dependencies**. Not on npm yet: build it with `npm ci` and `npm run build`.

## Setting up a site from a terminal

```sh
node dist/cli.js init      # npx pressdraft init, once it is on npm
```

It asks for the address of the site and a short name for it and does the same as the tool `setup`. It never asks for a
password: it says which environment variables to set, and stops until they are there. `--help` lists the options,
`setUp` is the same thing as a function. A test draft is uploaded only after a yes given when its plan is
shown; a yes typed or piped in before does not count, and with `--yes` nobody can say it. Then the plan is shown (`testPlan` in the result of `setUp`) and nothing is written to the site. With `PRESSDRAFT_<TARGET>_SITE` the password is tied to one site here too.

```js
import { checkArticle, checkOptions, loadProfile, openTarget } from 'pressdraft';

const profile = await loadProfile('.');
const check = await checkArticle('articles/stations', await checkOptions(profile, 'my-blog')); // works offline
const target = await openTarget(profile, 'my-blog'); // for planUpload and uploadDraft
```

## Converting Markdown

```js
import { convert } from 'pressdraft';

const content = convert('## Hello\n\n![A chart](images/chart.webp "Fig. 1")', {
  // ID and URL as returned by WordPress when the image was uploaded
  'images/chart.webp': { id: 101, url: 'https://example.invalid/chart.webp' },
});
```

`convert(markdown, media, options)` returns the post content, or throws a `ConvertError` with a stable
`code` and the `line` of the problem.

## Connecting to WordPress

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
  password store of the operating system is used by the MCP server only (setup, `forget_password`), not by the library.
- **REST path:** the client tries `/wp-json/` and falls back to `?rest_route=`, which works without pretty
  permalinks too. It sends no password until the site has answered like WordPress (unless you set `restPath` yourself).
- **Safety:** a password is sent over `https://` only, except to this computer. Redirects are not followed, so use
  the final address of the site. Requests are not retried: after a timeout, a post may exist already.
- **Errors** are `WpError` objects with a stable `code`, the HTTP `status` and the `wpCode` / `wpMessage` of
  WordPress.

This low-level client can do whatever the role of the user allows, including publishing and deleting. The
workflow below uses it to write drafts only. Give the tool an account with a limited role all the same.

## Articles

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
  warning. A GUID at the end of the address of a support article of Microsoft (`support.microsoft.com`,
  `support.office.com`) is public and not reported; in any other address it is. Reports give the line, never the value. Nothing is replaced for you, and **images are not checked**.
- **Categories** must exist. New tags are created only with `createTags`, and the plan lists them.

`planBlockEdit` and `applyBlockEdit` change a single top-level block, also in a published post. They start from the
current content in WordPress and keep every other block byte for byte. Make the same change in the article as well:
after a block edit of a draft that nobody edited in WordPress, the next upload puts the text of the article back.

Messages are `Message` objects: `String(message)` is English, `message.in('cs')` Czech. `describePlan` and
`describeUpload` write a whole plan or result as text. Errors have an English `message`; `localize(error, 'cs')`
translates it. Use the stable `code` in programs.

### Older Czech format

The header fields `titulek`, `perex`, `kategorie`, `stitky`, `nahled`, `nahled_alt`, `stav` and `datum` work as
aliases of the English ones, and `clanek.md` is accepted instead of `article.md`. Such an article keeps its state in
`publikace.json` with the field names `nahrano` and `korektura`, so older tools can go on working with it. The older
Czech site configuration and the Czech names in the anonymization rules are read too. No migration is needed. To switch to the new format, rename both files and these two fields (to `uploaded` and
`wordpress_edit`).

## The MCP server in other programs

The server works in other programs that speak MCP too:
`node plugin/server/pressdraft-mcp.mjs --project <folder of your project>`. It takes the credentials from the variables
`PRESSDRAFT_<TARGET>_SITE`, `_USER`, `_PASSWORD` and `_AUTHOR`, or from `PRESSDRAFT_OPTION_MAIN_*` and
`PRESSDRAFT_OPTION_TEST_*` as the plugin passes them. The image tool `redact_image` uses the packages pngjs and
jpeg-js, which are in the bundle; the library itself does not need them.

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
`npm install`; `npm run bundle:check` fails when it does not match the source. `claude plugin validate .` checks the
marketplace and `claude plugin validate plugin` the plugin.

The CI (`.github/workflows/ci.yml`) runs only for the tag of a main version, such as `v1.0.0`, and when it is started by
hand: **Actions → CI → Run workflow**, or `gh workflow run ci.yml`. So run `npm test`, `npm run scan` and
`npm run bundle:check` before every push.

The profile schema has one source, `src/profile/schema.ts`; `npm run schema` writes the JSON copy. Every text a user
can see is in `src/messages`, in both languages.

`npm run scan` fails when a file or a commit contains private data (e-mail and IP addresses, real URLs, local
paths). List your own private words in `.private-denylist`, one per line; git ignores that file.

`test/fixtures/expected-blocks.html` and the `expected` values in `edge-cases.json` come from the reference
converter that this package is a port of. Do not edit them by hand or regenerate them from this package. The one
difference made on purpose, the escaping of `<`, `>` and `--` in block attributes, is named in the test.

## Versions

`package.json` and `plugin/.claude-plugin/plugin.json` have the same version; the bundle check compares them. Claude Code
offers an update only when the version changes. Until 1.0 a minor version may change the interface. What changed is in the
[changelog](../CHANGELOG.md).

