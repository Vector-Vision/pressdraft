# Getting started with pressdraft

From the installation to your first published article. Czech version: [Začínáme](zaciname.md).

## How it works

pressdraft lets Claude write articles for your WordPress site and store them there as **drafts**. You work in one
folder on your computer, the **project**. You put your notes, scripts and screenshots into it; Claude writes the article
next to them, anonymizes what must not be published, and uploads the draft after you have approved a plan. You read the
draft in WordPress, correct it there if you like, and publish it yourself.

| Who | Does what |
|---|---|
| you | gives the source material, approves the outline and every plan, looks at the images, publishes in WordPress |
| Claude | reads the material, writes the article in your style, anonymizes, checks, plans and uploads the draft |
| pressdraft | converts the article to WordPress blocks, writes drafts only, never overwrites edits made in WordPress |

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
│     ├─ source/               ← your originals, never uploaded
│     └─ pressdraft.json       ← IDs of the post and the images; do not change
└─ published/                  ← finished articles
```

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

- **The categories exist.** pressdraft never creates a category; create them in WordPress first. New tags are created
  in WordPress too; pressdraft uses existing ones.

**An account for the tool.** Best is a WordPress user of its own, e.g. `writer-bot`, so that you can revoke its
password alone. Choose its role:

| Role | Author of new drafts | Risk |
|---|---|---|
| **Editor** | any user you name in the settings, set automatically | the account may also edit the posts of others |
| **Author** | always this account; you change the author in WordPress | safer: the account can change only its own posts |

Never use an administrator.

**An application password.** Open a private browser window, sign in to WordPress there as that user, and open this
address with your site in it:

```
https://blog.example.org/wp-admin/authorize-application.php?app_name=pressdraft
```

Click **Yes, I approve of this connection** and copy the password that appears; WordPress shows it only once. The
password is made for whoever is signed in, which is why the private window: not for your own administrator account.
It works only for programs, not for signing in, and you can revoke it at any time under **Users → Profile →
Application Passwords** (`/wp-admin/profile.php#application-passwords-section`). If you skip this step, the setup in
step 6 gives you the same link with your address in it, or says that your site does not offer application passwords.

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

In the Claude app you can also use **+** → **Add plugins**; pressdraft appears there once its marketplace was added,
e.g. with the second set of commands.

## 4. Fill in the settings

- **Claude app:** the installation opens no form. Open **Settings → Plugins → pressdraft → Settings** (marked **Needs
  setup**), fill in the fields and click **Save**.
- **Terminal:** `/plugin install` asks for the required fields. Later: `/plugin` → **Installed** → pressdraft →
  **Configure options**, or `/plugin configure pressdraft@pressdraft`.

| Field | Required | What to enter |
|---|---|---|
| Main site: address | yes | the address of your site exactly as it appears in the browser, e.g. `https://blog.example.org` |
| Main site: account for the upload | yes | the user name of the account from step 2 |
| Main site: application password | yes | the application password from step 2 |
| Main site: author of new drafts | no | the user name (slug) of the WordPress user who should be the author |
| Test site: … | no | the same for a test site |

**The settings apply to sessions started after you saved them.** Start a new session after a change.

The password is sent only to the address in the same settings. Claude never asks for it, and you should never type it
into the conversation.

## 5. Create the project and open it

Create an empty folder for your site, e.g. `Documents/my-blog`.

- **Claude app:** open the **Code** tab, choose this folder as the folder of a new session, and start the session.
- **Terminal:** go to the folder (`cd Documents/my-blog`) and run `claude`.

Every time you work on articles, open Claude in this folder.

## 6. Set up the site

Say:

> Set up my WordPress site with pressdraft.

Claude asks a few questions (the language of the messages, whether it is a test site, who approves the plans) and then
the setup:

- signs in and says what the role of the account means for the author,
- reads the categories, tags, authors and the blocks your site offers,
- writes the profile `pressdraft.config.json`, the style guide `styleguide.md` and the anonymization rules
  `anonymization.json`,
- creates the folders `inbox/`, `articles/` and `published/`, with a short README in `inbox/`,
- writes a `.gitignore` that keeps the `source/` folders and the anonymization rules out of git.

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
  harmless exceptions such as `example.com`. The file stays on your computer; git ignores it.

## 8. Give Claude the source material

Create one folder for each article in `inbox/`, e.g. `inbox/weather-station/`, and put everything for the article into
it. Add a sentence on what the article should be about, e.g. in a file `brief.md`, or say it to Claude.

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
  one place. Ask for it by name: "Let the pressdraft editor check and upload the article …".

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

The checks of pressdraft look for private data in the text and the scripts, **not in images**. For every image Claude
uses the tool `redact_image`: it covers the areas Claude names with a solid colour, can crop and shrink the image, and
writes a copy without metadata (location, camera, author) to `images/`. The original in `source/` stays as it is and
is never uploaded.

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
Writes a draft only. Approval: Jane. Plan code: B9C875FD37E1EB3F
```

You approve twice, and both are on purpose:

1. **The plan, in the conversation.** Read it and say "Yes, upload it." Claude may write only this plan; if the article
   or the post changes, it makes a new plan and asks again.
2. **The tool, in Claude Code.** Claude Code asks whether Claude may run `upload_draft` (or `edit_block`). Allow it once.
   Do not choose to allow it always: this prompt is what makes sure that a person approved every write.

After the upload Claude reports the status (`draft`), the ID and the link to the draft.

## 12. Proofread and publish in WordPress

Open the draft in WordPress, read it, and correct whatever you like right there. **Edits made in WordPress are kept**:
pressdraft never overwrites them. If you upload the article again, the plan says `edited-in-wordpress`, shows the
differences and writes nothing. Claude takes the changes into `article.md` only when you ask for it.

Publish the post in WordPress. pressdraft never publishes.

## 13. After publishing

- Tell Claude: "The article weather-station is published." Claude moves its folder to `published/`.
- **A series:** "Add the link to the next part into part 1." Claude changes only that one block.
- **A correction of a published article** is made block by block, never as a whole: "In the published article, fix the
  wind speed in the table." Claude shows the old and the new block; the change is public as soon as you approve it.

## Troubleshooting

| Problem | What to do |
|---|---|
| Claude has no pressdraft tools, or says the plugin did not start | Ask Claude: "Is Node.js 22 or newer installed?" If not, install it (step 1). Check that the plugin is enabled (Settings → Plugins, or `/plugin` → Installed). After installing or changing the settings, start a new session. |
| The setup says that credentials are missing | Fill in the settings (step 4), then start a new session. |
| 401, "not signed in", "credentials invalid" | Use the **application** password, not the login password, and the user name of the same account. Make a new one with the link in step 2. Check that a security plugin has not switched application passwords off. If both are right, the hosting drops the header `Authorization` (step 2). |
| 403, "not allowed" | The role of the account is too low (Contributor or Subscriber), or a security plugin blocks the REST API. |
| The site does not answer, or the REST API is not found | Check the address: exactly as in the browser, with or without `www`, with `https`. pressdraft does not follow redirects. Open `https://<your site>/?rest_route=/` in the browser. |
| "The password belongs to another site" | The address in the profile and in the settings differ, e.g. with and without `www`. Nothing was sent. Make them the same. |
| A category is missing | Create it in WordPress, then say "Read the categories of my site again." |
| The plan says `edited-in-wordpress` | Not an error: somebody edited the draft in WordPress, and that version counts. Nothing is uploaded. |
| An image is refused (WebP, GIF, HEIC) | Save it as PNG (screenshots) or JPEG (photos) and put it into `source/` again. |

## Update and uninstall

**Updates.** Plugins from other marketplaces than Anthropic's are not updated automatically unless you switch that on.
To update now: `/plugin` → **Installed** → pressdraft → **Update now**, or `claude plugin update pressdraft@pressdraft`
in a terminal. The new version is used from the next session on. To update automatically: `/plugin` →
**Marketplaces** → pressdraft → switch auto-update on. Read the [changelog](../CHANGELOG.md) after an update: a new
version may have new settings. Source:
[Claude Code documentation, Discover and install plugins](https://code.claude.com/docs/en/discover-plugins).

**Uninstall.** `/plugin uninstall pressdraft@pressdraft`, and `/plugin marketplace remove pressdraft` for the
marketplace. The settings and the stored application password stay in the configuration of Claude Code; to make the
password useless, revoke it in WordPress (**Users → Profile → Application Passwords**). Your project folder and your
articles are not touched.

## More

- [Reference](reference.md): the tools, the profile, the header of an article, the featured image, the Markdown, and
  what is guaranteed.
- [Security](../SECURITY.md): passwords, risks and what the plugin does not protect.
- [For programmers](library.md): the library, the command line program and the development.
