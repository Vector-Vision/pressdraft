# Getting started with PressDraft

From the installation to your first published article. Czech version: [Začínáme](zaciname.md).

## How it works

PressDraft lets Claude write articles for your WordPress site and store them there as **drafts**. You work in one
folder on your computer, the **project**. You put your notes, scripts and screenshots into it; Claude writes the article
next to them, anonymizes what must not be published, and uploads the draft after you have approved a plan. You read the
draft in WordPress, correct it there if you like, and publish it yourself.

| Who | Does what |
|---|---|
| you | gives the source material, approves the outline and every plan, looks at the images, publishes in WordPress |
| Claude | reads the material, writes the article in your style, anonymizes, checks, plans and uploads the draft |
| PressDraft | converts the article to WordPress blocks, writes drafts only, never overwrites edits made in WordPress |

The project looks like this once the first article is under way:

```
my-blog/                       ← the project: open Claude in this folder
├─ pressdraft.config.json      ← profile of your site (written by the setup)
├─ styleguide.md               ← how articles are written (you fill it in with Claude)
├─ anonymization.json          ← what must never be published
├─ .gitignore                  ← keeps originals and the rules out of git
├─ inbox/
│  └─ weather-station/         ← source material for one article
├─ articles/
│  └─ 2026-12-19-weather-station/
│     ├─ article.md            ← the text of the article (Markdown)
│     ├─ images/               ← anonymized images, these are uploaded
│     ├─ scripts/              ← anonymized scripts
│     ├─ source/               ← your originals; no image of an article is taken from here
│     └─ pressdraft.json       ← IDs of the post and the images; do not change
└─ published/                  ← finished articles
```

### Where your data goes

| Where | What |
|---|---|
| the AI model | everything Claude reads: the source material, **the original images**, the style guide and **the anonymization rules** with the names listed there. The model runs at its provider (Anthropic, with ChatGPT OpenAI); only a model on your own computer (possible in NEXI Studio) keeps it there. |
| your WordPress | the draft and the images the article uses, after you approved the plan |
| your disk | the whole project with the originals |

**Anonymization protects what goes to the website, not what the model reads.** Black out, crop or leave out what the model must
not see *before* you put it into `inbox/`. More: [security](../SECURITY.md#where-your-data-goes).

## 1. What you need

- **Claude Code**, in the Claude desktop app (the Code tab) or in a terminal, with a Claude account that can use it.
  See the [Claude Code documentation](https://code.claude.com/docs/en/overview).
- **Node.js 22 or newer**, the one program to install. On [nodejs.org](https://nodejs.org) download the LTS version
  and run the installer with its default choices. Not sure whether you have it? Ask Claude: "Is Node.js 22 or newer
  installed?" Nothing else is needed; image editing is part of the plugin.
- **A WordPress site you own**, with an account you may use for the tool. Try everything first on a WordPress that you
  own and where experiments do no harm, e.g. a copy of your site or a second small site.

## 2. Prepare WordPress

**Requirements of the site**

- **The REST API is reachable.** Open `https://<your site>/?rest_route=/` in a browser: you should see text starting
  with `{"name":`. If you see an error page, a security plugin or the hosting blocks the API.
- **Application passwords are switched on.** WordPress has them since version 5.6, but some security plugins switch them
  off. They also need https, except for a site on your own computer.
- **The hosting passes on the header `Authorization`.** Some hostings with Apache drop it, and then every request fails
  with 401 although the password is right. The fix is a line in the file `.htaccess` of the site, which your hosting
  support can add for you:

  ```apache
  SetEnvIf Authorization "(.*)" HTTP_AUTHORIZATION=$1
  ```

- **The categories exist.** PressDraft never creates a category; create them in WordPress first. New tags are created
  in WordPress too; PressDraft uses existing ones.

**An account for the tool.** Best is a WordPress user of its own, e.g. `writer-bot`, so that you can revoke its
password alone. Choose its role:

| Role | Author of new drafts | Risk |
|---|---|---|
| **Editor** | any user you name in the settings, set automatically | the account may also edit the posts of others |
| **Author** | always this account; you change the author in WordPress | safer: the account can change only its own posts |

Never use an administrator.

**The password: nothing to do now.** PressDraft signs in with an *application password* of this account, which works
only for programs and can be revoked at any time. You do not make it by hand: in step 6 the setup opens WordPress in
your browser, you click **Approve**, and the password goes straight to the password store of your system. Just know
the user name and password you sign in with as that account.

## 3. Install the plugin

In a Code session of the Claude app, or in Claude Code in a terminal, type (Claude Code 2.1.275 or later):

```
/plugin install pressdraft --marketplace Vector-Vision/pressdraft
```

In older versions, two commands:

```
/plugin marketplace add Vector-Vision/pressdraft
/plugin install pressdraft@pressdraft
```

In the Claude app you can also use **+** → **Add plugins**; PressDraft appears there once its marketplace was added,
e.g. with the second set of commands.

## 4. Fill in the address

- **Claude app:** the installation opens no form. Open **Settings → Plugins → PressDraft → Settings** (marked **Needs
  setup**), enter the address and click **Save**.
- **Terminal:** `/plugin install` asks for the address. Later: `/plugin` → **Installed** → PressDraft →
  **Configure options**, or `/plugin configure pressdraft@pressdraft`.

| Field | Required | What to enter |
|---|---|---|
| Main site: address | yes | the address of your site exactly as it appears in the browser, e.g. `https://blog.example.org` |
| Main site: account for the upload | no | leave empty; the approval in step 6 brings it |
| Main site: application password | no | leave empty; the approval in step 6 brings it. Filled in together with the account, it wins over the stored one; without the account it is not used |
| Main site: author of new drafts | no | the user name (slug) of the WordPress user who should be the author |
| Test site: … | no | the same for a test site |

**The settings apply to sessions started after you saved them.** Start a new session after a change. Without the
address, Claude Code does not start the tools of PressDraft at all, and the plugin stays marked **Needs setup**.

Claude never asks for the password, and you should never type it into the conversation.

## 5. Create the project and open it

Create an empty folder for your site, e.g. `Documents/my-blog`.

- **Claude app:** open the **Code** tab, choose this folder as the folder of a new session, and start the session.
- **Terminal:** go to the folder (`cd Documents/my-blog`) and run `claude`.

Every time you work on articles, open Claude in this folder.

## 6. Set up the site

Say:

> Set up my WordPress site with PressDraft.

**The first time, WordPress asks for your approval.** The setup opens a page of your site in the browser:

1. If the browser is signed in to WordPress as somebody else, e.g. as the administrator, copy the address into a
   private window. The password is made for whoever is signed in.
2. Sign in as the account from step 2 and click **Yes, I approve of this connection**. Signing in alone is not
   enough. The approval stays open for 30 minutes.
3. The page says that PressDraft received the password. Go back to the conversation and say "Go on." The setup checks
   the account and stores the password in the password store of your system (Windows Credential Manager, the macOS
   keychain, the Secret Service on Linux), only for this site. You never see or copy it.

WordPress 7.0 and newer send the password back to PressDraft by themselves. With an older WordPress, the setup opens a
page of PressDraft instead: approve on the page it links to, copy the password WordPress shows and paste it there.
An administrator account is refused: its password is revoked at once.

Claude asks a few questions (the language of the messages, whether it is a test site, who approves the plans) and then
the setup:

- signs in and says what the role of the account means for the author,
- reads the categories, tags, authors and the blocks your site offers,
- writes the profile `pressdraft.config.json`, the style guide `styleguide.md` and the anonymization rules
  `anonymization.json`,
- creates the folders `inbox/`, `articles/` and `published/`, with a short README in `inbox/`,
- writes a `.gitignore` that keeps the source material in `inbox/`, the `source/` folders and the anonymization
  rules out of git.

It changes no file that exists; to an existing `.gitignore` it only adds the missing lines and tells you which. Run it
again whenever you add categories or change the theme: "Read the categories of my site again."

## 7. Fill in the style guide and the anonymization rules

Both files start as neutral templates. Say:

> Let us fill in the style guide and the anonymization rules together.

Claude asks and writes the answers into the files. What belongs there:

- **Style guide:** the language and tone of the site, how readers are addressed, the usual length, the structure of an
  article (introduction, steps, summary), sections every article has (e.g. "Sources"), how code and images are
  described, words you do or do not use. A link to one or two of your best articles helps a lot.
- **Anonymization rules:** everything that must never be published: names of people and companies, your domains and
  host names, internal addresses, customer and user names, account IDs. You can list exact values and patterns, and
  harmless exceptions such as `example.com`. The file is not uploaded to WordPress and git ignores it,
  but **Claude reads it, so the model gets everything listed in it**. For something the model must not know, use a
  pattern instead of the exact value, or keep it out of the source material.

## 8. Give Claude the source material

Create one folder for each article in `inbox/`, e.g. `inbox/weather-station/`, and put everything for the article into
it. Add a sentence on what the article should be about, e.g. in a file `brief.md`, or say it to Claude.

**The model reads all of it, originals too** ([where your data goes](#where-your-data-goes)). Black out passwords, keys and
what the model must not see before you put a file here; the anonymized copies are made later, and only for the website.

| Material | Works | Note |
|---|---|---|
| notes, outlines, links | `.md`, `.txt` | links with a sentence on what they are for |
| scripts and code | `.ps1`, `.py`, `.sh`, `.js`, `.json`, `.yaml`, … | read whole; anonymized copies go to `scripts/` |
| screenshots and photos | `.png`, `.jpg`, `.jpeg` | Claude sees them; the plugin can anonymize these two formats |
| other images | `.webp`, `.gif` | Claude sees them, but to change them, save them as PNG first |
| photos from phones | `.heic` | not readable: export them as JPEG |
| PDF | `.pdf` | short files are read whole; if Claude cannot read a long one, save the pages you need as a separate PDF |
| Word, Excel | `.docx`, `.xlsx` | not readable: save as PDF or text, tables as CSV |

**Images.** PNG for screenshots, JPEG for photos. Take screenshots at their real size, not scaled down; 1200 to 2000
pixels wide is plenty, and the plugin can shrink larger ones. Number them in the order they belong in the article,
e.g. `01-console.png`. Crop away what is not needed before you take them, if you can.

What Claude can read is described in the
[Claude Code documentation](https://code.claude.com/docs/en/tools-reference).

## 9. Let Claude write the article

There are two ways to work with pressdraft:

- **The skill `/pressdraft:article`** goes the whole way: from source material to a draft. Claude uses it by itself when
  you ask for an article; you can also type `/pressdraft:article`.
- **The agent `pressdraft:editor`** is for finished articles: checking, uploading, a link to the next part, a change in
  one place. Ask for it by name: "Let the PressDraft editor check and upload the article …".

Say, for example:

> Write an article from inbox/weather-station.

Claude reads the material and **proposes an outline**: title, headings, categories, tags, which image goes where, and
questions about what is unclear. Answer the questions and approve or change the outline. Claude then creates
`articles/<date>-<name>/`, moves the material to its `source/` folder and writes `article.md` following your style
guide.

`article.md` is plain Markdown: you can read and change it in any text editor. How it will look on your site you see in
the WordPress draft.

More sentences that work:

| You want | Say |
|---|---|
| a list of articles and material | "What articles do I have?" |
| a check | "Check the article weather-station." |
| a change | "Make the introduction shorter." / "Add a section about calibration." |
| a series | "Split it into two parts." |
| the upload | "Upload it to the test site." / "Upload it to WordPress." |

## 10. Images: anonymized copies

The checks of PressDraft look for private data in the text and the scripts, **not in images**. For every image Claude
uses the tool `redact_image`: it covers the areas Claude names with a solid colour, can crop and shrink the image, and
writes a copy without metadata (location, camera, author) to `images/`. The original in `source/` stays as it is.
PressDraft uploads exactly the images the article uses, so an article must take them from `images/` only; the plan lists
every file, and one from `source/` there is a mistake.

Claude looks at every copy again. **You must look at it too**: open the files in `images/` and check every corner,
the title bar, tabs, notifications and reflections. If something is left, say "In 01-console.png the user name at the
bottom is still visible."

## 11. Approve the plan and upload the draft

Before anything is written to WordPress, Claude shows you a **plan**: the site, whether a draft is created or changed,
the images, categories, tags, the author and warnings, and a plan code. It looks like this:

```text
Article: Reading the weather station
Target: test, https://test.example.org
Result: create
use: category Weather (id 4)
upload: image images/01-console.png (new)
upload: image images/02-station.jpg (new)
create: post (draft, slug reading-the-weather-station)
Warning: The scan does not read images (2). Look at each of them before you approve the plan.
Writes a draft only. Approval: Jane.
Plan code: B9C875FD37E1EB3F
```

You approve twice, and both are on purpose:

1. **The plan, in the conversation.** Read it and say "Yes, upload it." Claude may write only this plan; if the article
   or the post changes, it makes a new plan and asks again.
2. **The tool, in Claude Code.** Claude Code asks whether Claude may run `upload_draft` (or `edit_block`). Allow it once.
   Do not choose to allow it always: this prompt is what makes sure that a person approved every write.

After the upload Claude reports the status (`draft`), the ID and the link to the draft.

## 12. Proofread and publish in WordPress

Open the draft in WordPress, read it, and correct whatever you like right there. **Edits made in WordPress are kept**:
PressDraft never overwrites them. If you upload the article again, the plan says `edited-in-wordpress`, shows the
differences and writes nothing. Claude takes the changes into `article.md` only when you ask for it.

Publish the post in WordPress. PressDraft never publishes.

## 13. After publishing

- Tell Claude: "The article weather-station is published." Claude moves its folder to `published/`.
- **A series:** "Add the link to the next part into part 1." Claude changes only that one block.
- **A correction of a published article** is made block by block, never as a whole: "In the published article, fix the
  wind speed in the table." Claude shows the old and the new block; the change is public as soon as you approve it.

## Troubleshooting

| Problem | What to do |
|---|---|
| Claude has no PressDraft tools, or says the plugin did not start | Is the address filled in (step 4)? Without it Claude Code does not start the tools; then start a new session. Ask Claude: "Is Node.js 22 or newer installed?" If not, install it (step 1). Check that the plugin is enabled (Settings → Plugins, or `/plugin` → Installed). After installing or changing the settings, start a new session. |
| The setup says that the password was received but the site did not answer in time | Do not approve again. Say "Go on": the setup goes on with the same password. A slow site may need a few such steps. |
| The setup says that an unused password "PressDraft" may be left in WordPress | An earlier approval did not end in a stored password. In WordPress, under Users → Profile → Application passwords, revoke the "PressDraft" password that is not used (the stored one shows a recent "Last used"). |
| Codex: a tool says that it does not know the folder of the project | Start the conversation in the folder of your site. Codex then gives that folder to the tool; otherwise the tool asks for it. |
| The answer is "working" | The site answers slowly. In Claude Code and Codex the work goes on: say "Go on". In NEXI Studio there is no result yet: the agent should call again in the same answer; if it ends the answer instead, say "Go on". Nothing is written twice. |
| The setup waits for an approval, but no browser opened | Ask Claude for the approval link and open it yourself (in a private window if you are signed in as somebody else). |
| The setup says that the site does not offer application passwords | A security plugin switched them off, or the site has no https. Ask the administrator of the site to allow them. |
| The setup refused an administrator | Sign in as the account for the tool, e.g. in a private window, and run the setup again. |
| The setup says that the password could not be stored | Your system has no password store PressDraft can use (on Linux: install `secret-tool` and a keyring). Enter the account and the application password in the settings (step 4) instead. |
| 401, "not signed in", "credentials invalid" | The password was revoked in WordPress, or the settings hold a wrong one. Say "Forget the stored password" and run the setup again, or correct the settings (the **application** password, not the login password). Check that a security plugin has not switched application passwords off. If both are right, the hosting drops the header `Authorization` (step 2). |
| The login is "only half filled in", or a result has a notice about an application password without an account | The settings have only the password, or only the account. See [A password in the settings that cannot be cleared](#a-password-in-the-settings-that-cannot-be-cleared). |
| 403, "not allowed" | The role of the account is too low (Contributor or Subscriber), or a security plugin blocks the REST API. |
| The site does not answer, or the REST API is not found | Check the address: exactly as in the browser, with or without `www`, with `https`. PressDraft does not follow redirects. Open `https://<your site>/?rest_route=/` in the browser. |
| "The password belongs to another site" | The address in the profile and in the settings differ, e.g. with and without `www`. Nothing was sent. Make them the same. |
| A category is missing | Create it in WordPress, then say "Read the categories of my site again." |
| The plan says `edited-in-wordpress` | Not an error: somebody edited the draft in WordPress, and that version counts. Nothing is uploaded. |
| An image is refused (WebP, GIF, HEIC) | Save it as PNG (screenshots) or JPEG (photos) and put it into `source/` again. |

### A password in the settings that cannot be cleared

In the Claude app the password field looks empty even when a password is saved in it. It cannot be cleared there: an
empty field keeps the old password, and a space is not saved (tried on Windows in December 2026). When the account next
to it is empty, half a login is left in the settings. Take the first of these that suits you:

1. **Leave it.** When you approved the connection in WordPress (step 6), PressDraft uses the stored login, sends the old
   password nowhere and only gives a notice in the result. When it is not approved yet, say "Set up my site" and approve
   it. If it is the account alone that is filled in, it must be the approved one; otherwise clear it in the settings.
2. **Fill in the whole login.** Enter the account and its valid application password in the settings. Then it wins over
   the stored one.
3. **Remove only that old password.** On Windows it is in the file `.credentials.json` in the folder `.claude` of your
   home folder (`%USERPROFILE%\.claude\.credentials.json`). The documentation of Claude Code does not describe this way;
   we have only tried it. The file also holds your sign-in to Claude and to other services, so send it to nobody, do not
   paste it into a conversation, and edit it yourself:
   1. Quit the Claude app completely (in the notification area too), and Claude Code in the terminals.
   2. Copy the file as a backup into the same folder.
   3. In a text editor find `pluginSecrets`, in it `pressdraft@pressdraft`, and delete only the entry
      `main_app_password` (for a test site `test_app_password`), with a comma that would be left over. Change nothing else.
   4. Save, start the app and say "Check the connection to my site."
   5. When everything works, delete the backup: it holds the same sign-ins. When the app does not start or signed you
      out, quit it and put the backup back.

   On macOS these passwords are usually in the Keychain, not in the file; take the first or the second way there.

Revoke a password you no longer use in WordPress too (**Users → Profile → Application Passwords**).

## Update and uninstall

**Updates.** Plugins from other marketplaces than Anthropic's are not updated automatically unless you switch that on.
To update now: `/plugin` → **Installed** → PressDraft → **Update now**, or `claude plugin update pressdraft@pressdraft`
in a terminal. The new version is used from the next session on. To update automatically: `/plugin` →
**Marketplaces** → PressDraft → switch auto-update on. Read the [changelog](../CHANGELOG.md) after an update: a new
version may have new settings. Source:
[Claude Code documentation, Discover and install plugins](https://code.claude.com/docs/en/discover-plugins).

**Uninstall.** First say "Forget the stored password of my site": the tool `forget_password` deletes it from the
password store of your system. Then `/plugin uninstall pressdraft@pressdraft`, and `/plugin marketplace remove
pressdraft` for the marketplace. Settings you filled in stay in the configuration of Claude Code. Revoke the password
in WordPress too (**Users → Profile → Application Passwords**, `/wp-admin/profile.php#application-passwords-section`),
then it is useless wherever it is left. Your project folder and your articles are not touched.

## ChatGPT (Codex)

PressDraft works with Codex in the ChatGPT app too: the same tools and the same skill, with a manifest of its own.
Tried in the ChatGPT app on Windows: on 2026-12-27 from a local folder, on 2026-12-28 added from GitHub, including
the question who the author is, both against a local test site. Not tried yet: the approval page of WordPress from
the app (the password was stored already), macOS and Linux.

1. **Node.js 22 or newer** and **WordPress** as in steps 1 and 2.
2. **Install in the app:** on the page of plugins, add a marketplace of plugins with the source
   `Vector-Vision/pressdraft`; the app accepts a GitHub repository, a Git URL or a local folder, and the other fields
   stay empty. Then install PressDraft from the catalog of that marketplace. The detail of the installed plugin shows
   the MCP server PressDraft, the skill Article and the version.

   **Or in a terminal**, where the command `codex` works:

   ```
   codex plugin marketplace add Vector-Vision/pressdraft
   codex plugin add pressdraft@pressdraft
   ```

   `codex plugin list` then shows `pressdraft@pressdraft  installed, enabled`. The tools are there in conversations
   started after the installation.
3. **The project:** start the conversation in the folder of your site, as in step 5. PressDraft takes the working
   folder of the conversation as the project; it never works in the folder of the plugin, the home folder or the root
   of a drive.
4. **Set up the site:** there are no plugin settings in Codex, so name the address in the conversation:

   > Set up my WordPress site https://blog.example.org for PressDraft.

   The approval in WordPress is the same as in step 6, and the password goes to the password store of your system,
   for that address only. If the account may make another user the author, Codex then asks you who the author of new
   drafts is; the answer is written to the profile, and the signed-in account is a valid answer too.
5. **Approvals:** the approval that counts is the plan in the conversation: before every upload you see the plan,
   with the author, and Codex uploads only the plan you approved. Do not count on a dialog of the app. The tools that
   write (`setup`, `list_terms`, which updates the profile, `upload_draft`, `edit_block`, `redact_image`,
   `forget_password`) need an approval in Codex, but in the desktop app an AI reviewer gives it by default ("Approve
   for me"), and then you are not asked. To approve them yourself, choose **Ask for approval** in the permissions
   control below the message box, or set `approvals_reviewer = "user"` in the configuration of Codex
   ([OpenAI: Auto-review](https://learn.chatgpt.com/docs/sandboxing/auto-review)).
6. **A slow site:** a call answers within about 45 seconds. If the site is slower, the answer is "working" and the
   work goes on; Codex asks again and gets the result. Nothing is written twice.
7. **Articles:** steps 7 to 13 are the same; where they say Claude, it is Codex.

**Uninstall:** say "Forget the stored password of my site", then uninstall the plugin in its detail in the app (or
`codex plugin remove pressdraft@pressdraft` in a terminal), and remove the marketplace with
`codex plugin marketplace remove pressdraft`. Revoke the password in WordPress as described above.

## Claude Desktop and NEXI Studio: the package

For apps that install a package `.mcpb` (MCP Bundle) there is one file with the same tools:
`pressdraft-<version>.mcpb`. These apps have no access to the files of the project by themselves, so the package adds
three tools: `guide` (how to write an article here, with the rules of the skill, the style guide and the rules of
your site), `read_file` (the inbox, the source material and the articles, images included) and `write_article`
(writes the article in its folder and checks it). They reach only the folder for articles, never the home folder, a
link out of it or another article's files, and they never overwrite a change made meanwhile.

**Get the file:** open the [latest release](../../../releases/latest) and download
`pressdraft-<version>.mcpb` under **Assets**. Nothing has to be built. The package is not signed: install only a file
you downloaded from this repository yourself. The text of the release has the SHA-256 checksum of the file; in
PowerShell, `Get-FileHash <file>` shows the one of yours. If you prefer to build it: `npm ci` and `npm run mcpb` in a
copy of the repository make `dist-mcpb/pressdraft-<version>.mcpb`.

**The two settings** the app asks for when you install the package:

| Setting | What to fill in |
|---|---|
| Folder for articles | a folder of its own for the project. The default is the folder `pressdraft` in your home folder; NEXI Studio shows it as `${HOME}/pressdraft`, which means the same. It is created if it does not exist. Not the home folder itself or the root of a drive. |
| Address of the site | the address of your WordPress, exactly as in the browser. It may stay empty; then name it in the conversation. |

There is no field for a password, on purpose: the password comes by the approval in WordPress, as in step 6, and goes
to the password store of your system.

### Claude Desktop

Tried in the app on Windows (2026-12-29) with a test site: the installation from the file, setting up the site, an
article from the inbox, the plan, the approval and the upload of the draft with the right author. The password of the
site was already in the password store, so the approval in WordPress was not tried from Claude Desktop.

1. **WordPress** as in step 2. Node.js is not needed: Claude Desktop has its own.
2. **Install:** in Claude Desktop **Settings → Desktop app**, **Manage** next to Extensions (in the older layout
   **Settings → Extensions**), then **Advanced settings → Install Extension…**, choose the file and follow the prompts
   ([Claude Help Center: Getting started with local MCP servers on Claude Desktop](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop),
   read 2026-12-28). The package is not signed; Claude Desktop installs it all the same. Fill in the two settings and
   check that the extension is on: while a required setting is missing, Claude Desktop does not turn it on by itself.
3. **Set up the site:** in a new conversation say "Set up my WordPress site for PressDraft." The approval page of
   WordPress opens in the browser; approve it, then say "Go on". If the account may make another user the author,
   Claude asks you who it is.
4. **The first article:** put the source material into the folder `inbox/<topic>/` of the folder for articles, then
   say "Write an article from inbox/<topic>." Claude calls `guide` first and follows it: the outline, the text, the
   check, the plan, and the upload after you approve the plan.
5. **Approvals:** the plan in the conversation is the approval that counts. Claude Desktop may ask you to allow each
   tool too.
6. **Update:** a file installed by hand is updated by hand: install the file of the new version the same way.
   **Uninstall:** say "Forget the stored password of my site" first, then open the extension in the list of extensions
   and remove it there (the Help Center does not describe this step). Revoke the password in WordPress as described in
   "Update and uninstall". The folder for articles stays.

Not known yet: whether Claude Desktop shows the default folder filled in or as `${HOME}/pressdraft` (both mean the
folder `pressdraft` in your home folder), and whether it shows the images from `read_file` to the model (if not, Claude
says that it has not seen them).

### NEXI Studio

Tried in the window of the app (2026-12-29) with a test site and small local models: the import, the setup with the
approval in WordPress, an article from the inbox, the plan, the approval and the upload of the draft with the right
author.

A small local model writes a weaker text than a large one and gets lost more easily. It helps to send the steps one by
one (setup, article, plan, approval) and to read the article before you approve.

NEXI Studio starts the server for each answer of the agent and ends it after the answer. PressDraft is made for that:
the approval waits in a small process of its own, and an upload cut off in the middle is found and finished by the next
plan, never made twice.

1. **WordPress** as in step 2. Node.js is not needed: NEXI Studio runs the server itself.
2. **Import:** on the screen **MCP servery**, **Importovat .mcpb…**, choose the file, choose the folder for articles
   with **Vybrat…** (or keep `${HOME}/pressdraft`: the folder `pressdraft` in your home folder), fill in the address
   and click **Importovat a přidat**. The server appears among the external
   servers.
3. **In a conversation:** choose the server under **+ → 🔌 MCP servery…** in the Chat, or in the tab **Nástroje** of an
   agent. Every call of a tool is allowed according to **Nastavení → Agenti**; allow the tools of PressDraft when the
   app asks.
4. **Set up the site:** "Set up my WordPress site for PressDraft." The answer gives the approval link; if no browser
   opened, open it yourself. Approve it in WordPress, then say "Go on" in a new message. If the account may make another user the
   author, the agent asks you who it is.
5. **The first article:** as in Claude Desktop, step 4. The agent calls `guide` and works through `read_file` and
   `write_article`. The plan you approve in the conversation is the approval that counts. The plan ends with
   `Plan code: …`; approve with the sentence the agent gives, e.g. "I approve plan B9C875FD37E1EB3F". If the agent did
   not show a code, do not approve: ask for the plan again.
6. **Update:** **Importovat .mcpb…** with the new file and "nahradit novou verzí". **Uninstall:** "Forget the stored
   password of my site" first, then **Odebrat** at the server (it deletes the unpacked package too). Revoke the
   password in WordPress. The folder for articles stays.

Good to know about NEXI Studio:

- Only text reaches the model: an image from `read_file` is shown as "[netextový obsah]", and the agent says that it
  has not seen it. Look at the images yourself.
- NEXI Studio does not send a call whose arguments look like a secret: `password`, `pwd` or `heslo` followed by
  `:` or `=` and a value, a token or a private key, also in the text of an article. Write such an example without
  the colon or equals sign, e.g. `-Password <password>`, or edit that part of the file yourself.
- If a tool says that the folder for articles cannot be used, import the package again with "nahradit novou verzí"
  and choose the folder with **Vybrat…**; a new conversation then uses it.
- A call may take at most 2 minutes; PressDraft answers "working" after 100 seconds and the agent should call again in
  the same answer. "working" means that there is no result yet: no plan, nothing uploaded. If the answer ends first
  (a small model may do that), the next call starts again from the beginning; on a slow site say "Go on" once more.
  PressDraft reads the site several requests at a time, and an upload starts no write in the last quarter of a call,
  so that no write is cut off.
- If nobody has chosen the author of new drafts and the account may choose one, the plan warns about it. Say who the
  author is (also your own account) and the agent saves it with `setup`.
- The agent runs on a local model. Check its article and its plan the more carefully.

## More

- [Reference](reference.md): the tools, the profile, the header of an article, the featured image, the Markdown, and
  what is guaranteed.
- [Security](../SECURITY.md): passwords, risks and what the plugin does not protect.
- [For programmers](library.md): the library, the command line program and the development.
