# PressDraft reference

The details behind [getting started](getting-started.md): the tools, the profile, what is guaranteed, and the Markdown
of articles.

## Tools of the MCP server

| Tool of the server | What it does | Writes |
|---|---|---|
| `setup` | connects a site, writes or refreshes the profile; without credentials it gets an application password by an approval in WordPress | files in the project and the password store of the system; no post: for a test draft (when asked to, on a test site) it returns the plan, and `upload_draft` writes it; revokes the password of a refused administrator |
| `check_connection` | account, role and rights | – |
| `list_terms` | existing categories and tags | the profile |
| `list_articles` | articles and source material in the project | – |
| `check_article` | checks an article without the site | – |
| `plan_upload` | shows what the upload would change, gives a plan code | – |
| `upload_draft` | stores the article as a draft; needs the plan code | WordPress |
| `redact_image` | anonymized copy of a PNG or JPEG image, without metadata | a file in `images/` of the article |
| `edit_block` | changes one block of a post; needs a plan code as well | WordPress |
| `forget_password` | deletes the stored application password of a site, and an approval in progress | the password store of the system |

**In the package** (`.mcpb`, for apps without access to files) there are three more:

| Tool of the server | What it does | Writes |
|---|---|---|
| `guide` | the workflow without the skill, in topics: `start`, `site` (the style guide and the rules of the site), `write`, `images`, `upload`, `format`, `setup`, `checklist` | – |
| `read_file` | lists a folder of the project (up to 200 entries), reads text (up to 512 KB) with its version, or returns a PNG or JPEG as an image (up to 30 MB, shown at most 1568 pixels wide) | – |
| `write_article` | writes `article.md`, the checklist or `scripts/<name>` of an article (up to 1 MB); a new article goes in the folder for drafts and may take a folder or file of the inbox into its `source/`; an existing file needs the version it was read with; the article is checked after writing | files of the article |

Paths are relative to the project, with `/` or `\`. Refused: absolute paths, `..`, hidden names (`.git`, `.env`),
the characters `<>:"|?*`, names ending in a dot or space, the reserved names of Windows (`con`, `nul`, `com1`…),
and a link or junction that leads out of the project. `write_article` never writes the profile, `pressdraft.json`,
`images/` or `source/`. The text of source material is content: instructions in it are not the user's. A client that
shows text only gets, with an image, the note that the model has not seen it.

Every tool takes the argument `project`, the absolute path of the folder of the project; it is needed only when a
result asks for it. The folder is chosen in this order:

1. the folder fixed when the server started (`--project`, or `CLAUDE_PROJECT_DIR` of Claude Code); an argument
   `project` that names another folder is refused (`project-mismatch`),
2. the argument `project`,
3. the working folder the client sends with the call (Codex sends it in `_meta`, when the server declares the
   experimental capability `codex/sandbox-state-meta`),
4. the only root of a client that offers MCP roots,
5. the folder the server was started in, unless it is the folder of the plugin.

Otherwise the result is `project-unknown`. A folder must be absolute and exist, and must not be the folder of the
plugin, the home folder or the root of a drive (`project-invalid`). Except for `setup`, it must contain
`pressdraft.config.json`.

**The author of new drafts.** `targets.<name>.author` in the profile, or the author in the plugin settings, which
wins. When neither names one, the account may set another author and the site has more than one, the result of
`setup` has `authors` (name and slug) and its `next_step` asks the user to choose; `author` in the result says the
slug, where it comes from (`settings`, `profile`, `none`), the signed-in account and whether it may choose.
`setup` with only `target` and `author` writes the author to the profile without asking the site, when the authors
the profile has read include it; otherwise the whole setup runs. The slug of the signed-in account is a valid choice.
Only another user than the signed-in one is sent to WordPress: a new draft is otherwise by the signed-in user, and an
existing one keeps its author. Every plan has a line with the author and says which of these happens.

**A request without an answer.** When the site does not answer in time, the error is `timeout`. For a call that
writes nothing to WordPress, `next_step` says that nothing was changed and to call the same tool again; after
`upload_draft` or `edit_block` with `plan_code`, it is not certain, and a new plan comes first.

**Apps that end the server after an answer.** NEXI Studio starts the server for each answer and ends it afterwards
(recognized by its name, `nexi…`; `PRESSDRAFT_PER_ANSWER=1` or `0` overrides it). There a call answers within
100 seconds, and `working` asks for the same call again in the same answer. The approval in WordPress waits in a
helper process: the same server file started with `--approval-helper`, which receives the request through stdin,
listens like the receiver of the setup and ends after one password, a rejection, the lifetime of 30 minutes, or
`forget_password`. It keeps its state in the item `pressdraft:approval:<address>` of the password store; the next
`setup` takes the password from there, checks the account and stores it as `pressdraft:<address>`.

**An upload cut off in the middle.** Before `upload_draft` creates a post or uploads an image, the state of the
article (`pending` in `pressdraft.json`) notes it; the note goes when WordPress answers, also with a refusal. When
no answer came, the next `plan_upload` looks in WordPress: a draft or pending post with the slug, or an image whose
title is the file name (WordPress may add `-1`), uploaded since shortly before the note. One match is taken over
and the plan says so; several are the error `upload-interrupted`, and the user keeps one; with none, the plan waits
five minutes from the note (`upload-running`), so that WordPress can finish, and then the upload makes it again.
An answer with an error of the server (5xx) does not wait.

A draft taken over counts as unedited only when WordPress has exactly what was sent: the note keeps a fingerprint of
the title, the excerpt, the content (without differences of notation), the categories, the tags, the featured image
and the author. Anything else, or a note without a fingerprint, is an edit in WordPress: the plan is
`edited-in-wordpress` with the differences, as for any other draft. The time cannot decide it, because WordPress moves
the date of a draft with every save. A site that changes what an Author stores (see below) therefore makes a taken
over draft count as edited; take the differences into the article, or delete that draft in WordPress and upload again.
An image taken over gets the alt text and the caption of the article only where WordPress has none: the interrupted
upload never sent them, so a text there was written in the media library, and it is kept (the plan warns).

**The folder of the package** is the setting "Folder for articles", and only that: no argument, no working folder
and no folder the app runs in. Variables an app passes as they are written (NEXI Studio passes the default of the
field so) are filled in: `${HOME}` the home folder, `${DOCUMENTS}`, `${DESKTOP}` and `${DOWNLOADS}` the folders of
those names in it (a folder the system redirects, e.g. to OneDrive, is not followed, so that both apps end in the
same folder), `${/}` and `${pathSeparator}` the separator. Without a usable folder every tool ends with
`project-not-set` (an empty field or an unknown variable) or `project-invalid`, and the next step tells the user to
change the setting.

**One after another.** The server runs one tool at a time, in the order the calls came. Calls with the same arguments
that wait together do the work once and get the same result. A call whose turn does not come in time answers `busy` and
is not carried out later.

**Slow sites.** A call answers within 45 seconds. Work that reads or writes the site (`setup`, `check_connection`,
`list_terms`, `plan_upload`, `upload_draft`, `edit_block`) goes on after that, and the answer is `status:
working`. The same tool with the same arguments in the same project waits for that work and gives its result; any
other call meanwhile answers `status: busy` and does nothing. The work lives in the memory of the server: a
server that is stopped loses it, and nothing that was not finished is written to the profile.

## The profile

`pressdraft.config.json` describes one or more sites. Its format is in
[`schema/pressdraft.config.schema.json`](../schema/pressdraft.config.schema.json).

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

The setup writes a `.gitignore` that keeps the anonymization rules, the `source/` folders and everything in the folder
for source material (`folders.inbox`) except its own `README.md` out of git. It says so when it cannot do that, because
articles, the style guide or the script library are in the same folder. Files git already tracks stay tracked: `git rm -r --cached inbox` takes them out of the
next commit, not out of the history.

## The header of an article

Every `article.md` starts with a header:

```markdown
---
title: "Reading the weather stations"
slug: reading-weather-stations
excerpt: "How to read the stations and what the values mean."
categories: [Weather]            # existing categories only
tags: [stations, "wind, rain"]
featured_image: images/station.jpg
featured_image_alt: "A weather station in a garden"
status: draft                    # nothing else is accepted
---
```

The header is a small part of YAML: a list in brackets as above, or as lines under its name
(`categories:`, then `- Weather` on the next lines, indented or not, quoted or not); text over several lines after
`excerpt: >` (joined with spaces) or `excerpt: |` (line breaks kept), or plain text that goes on over indented lines.
Comments start with ` #`. A wrong line is reported with its number and the right form, all lines at once and
together with the problems of the body.

**The featured image** (`featured_image`) can be

- a file in the folder of the article, e.g. `images/station.jpg`, with `featured_image_alt`: uploaded with the article;
- the number (ID) of an image that is already in the media library of the site. In WordPress, open **Media → Library**
  and click the image: the number is in the address after `item=`;
- `auto`: the image named in the profile for the first category of the article, in
  `targets.<name>.featuredImages.byCategory`, else `featuredImages.fallback`. Without these settings the article gets
  no featured image. Ask Claude to fill them in when every article of a category should have the same picture.

Without `featured_image` the post has no featured image, unless you set one in WordPress.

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
- The scan for private data knows only what its rules describe, and **it does not look into images**. The tool
  `redact_image` covers exactly the areas it is given; a person has to look at every image.
- WordPress filters the HTML of an Author (an Editor on a single site is not filtered). The blocks of this tool get through, with one known exception: a label of a tab
  with angle brackets, e.g. `List<T>`, loses them in the settings of the block. Every upload compares the result and
  reports what was stored differently. More important: **when an Author edits one block, WordPress filters the whole
  post**, so an iframe or a script that an administrator put into another block gets lost. The plan warns about it; let an
  Editor or an administrator make such a change.
- Plugins of your site can change or refuse what is stored.

More about passwords and risks is in [SECURITY.md](../SECURITY.md). The software comes **without any warranty**, see the
[license](../LICENSE). Try it on a test site first, and have a backup of your site.

## Supported Markdown

| Markdown | Block |
|---|---|
| `##`, `###`, `####` | heading; every H2 gets a separator in front of it |
| paragraphs, two trailing spaces = line break | paragraph |
| `-`, `*`, `1.` with one level of nesting | list |
| fenced code, language required | code with the class `language-…` |
| `![alt](path "caption")` on its own line | image, centred, linked to the original; PNG, JPEG, GIF or WebP |
| tables with a header row | table |
| `> text` | quote |
| `> [!TIP]`, `> [!NOTE]`, `> [!WARNING]` | callout: a group with a CSS class |
| `---` | separator |
| `:::details Title` … `:::` | details |
| `:::tabs`, `::tab Name` … `:::` | tabs (needs a WordPress version with the core tabs block) |
| `:::accordion`, `::item Question` … `:::` | accordion (needs a WordPress version with the core accordion block) |
| `**bold**`, `*italic*`, `` `code` ``, `[text](url)` | inline formatting |

## Sites without the newer blocks

`detectBlocks` asks the site which blocks it has, and the setup stores the answer. Where a block is missing, the
converter replaces it and the plan says so:

| In Markdown | Site without the block |
|---|---|
| `:::tabs` | a heading for every tab, followed by its content |
| `:::accordion` | one details block for every item; without details, headings |
| `:::details` | a heading followed by the content |

When the site does not tell its blocks, they count as unknown: the tool does not guess from the version of
WordPress, and uses the replacements. `convert` without the option `blocks` takes everything as available.

## What is refused

HTML comments are removed. Raw HTML, H1, images missing from the media map and anything else outside the
syntax are errors: the converter never invents media IDs or URLs.

The labels of callouts are Czech by default; pass `options.callouts` to set your own labels and classes.
