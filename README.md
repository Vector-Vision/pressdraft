# pressdraft

Turns Markdown articles into WordPress posts made of core Gutenberg blocks. The goal is a publishing
pipeline that only ever writes **drafts**: a person always decides what goes live.

> **Status: early development.** The library works: converting, the WordPress client, the plan / upload
> workflow, and the setup of a new site. The MCP server and the Claude Code plugin are planned. Nothing is
> published to npm yet.

## Setting up a site

```sh
npx pressdraft init
```

The setup asks for the address of the site and a short name for it, checks the connection and the role of the
account, reads the categories, tags, authors and blocks, and writes `pressdraft.config.json`, a short style guide and
rules for anonymization. On a test site it can also create a draft with every kind of block. It never asks for a
password: it says which two environment variables to set, and stops until they are there. Files that exist already
are kept, except that the profile gets the new values. `npx pressdraft init --help` lists the options, `setUp` is the
same thing as a function.

**The account needs the role Author**, not more. WordPress filters the HTML of authors; the blocks this tool writes
get through, and the upload reports any block that WordPress stored differently from what it was sent.

### The profile

`pressdraft.config.json` describes one or more sites. Its format is in
[`schema/pressdraft.config.schema.json`](schema/pressdraft.config.schema.json).

| Setting | Meaning |
|---|---|
| `language` | language of messages, `en` (default) or `cs` |
| `styleguide`, `anonymization` | paths to your style guide and anonymization rules |
| `checks` | `titleMaxLength` (70), `requiredSections`, `checklist` |
| `scriptLibrary` | optional: a section of the article must contain a script from a folder unchanged |
| `callouts` | labels and CSS classes of the callouts; the styles themselves belong to your theme |
| `targets.<name>` | `url`, `restPath`, `test`, `author`, `approver`, `featuredImages` |
| `targets.<name>.cache`, `.capabilities` | what the setup read from the site; run it again to refresh them |

A profile with a password is refused. Writing drafts only, the approval of plans and the protection of edits made
in WordPress cannot be switched off there. The cache contains the names of the authors of the site; think of that
before you publish the file.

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
  keychain of the operating system is not supported yet.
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
  warning. Reports give the line, never the value. Nothing is replaced for you, and **images are not checked**.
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

## Development

Needs Node.js 22 or newer.

```sh
npm ci
npm test
npm run scan
```

The integration tests are skipped unless `PRESSDRAFT_TEST_URL`, `PRESSDRAFT_TEST_USER` and
`PRESSDRAFT_TEST_PASSWORD` are set. They accept only a WordPress on this computer, where they create drafts and
images, publish one of the posts, and delete them all. Run them as an Author, and on an older WordPress too.

The profile schema has one source, `src/profile/schema.ts`; `npm run schema` writes the JSON copy. Every text a user
can see is in `src/messages`, in both languages.

`npm run scan` fails when a file or a commit contains private data (e-mail and IP addresses, real URLs, local
paths). List your own private words in `.private-denylist`, one per line; git ignores that file.

`test/fixtures/expected-blocks.html` and the `expected` values in `edge-cases.json` come from the reference
converter that this package is a port of. Do not edit them by hand or regenerate them from this package. The one
difference made on purpose, the escaping of `<`, `>` and `--` in block attributes, is named in the test.

## License

[MIT](LICENSE)

This project is not affiliated with or endorsed by the WordPress Foundation.
