# pressdraft – plugin for Claude Code

Write articles in Markdown and store them as drafts on your WordPress site. Claude checks the article, shows you a plan
and writes only after you have approved it. Nothing is ever published: you do that in WordPress.

The plugin contains

- the MCP server `pressdraft` with eight tools, from the setup of a site to the edit of a single block,
- the skill `/pressdraft:article`: from source material to a draft, with the style guide of your site and anonymization,
- the agent `pressdraft:editor` for checking and uploading finished articles.

## What you need

- Node.js 22 or newer on the `PATH`. Nothing is installed or downloaded when the plugin runs.
- A WordPress account with the role **Editor** or **Author** and an application password for it.

## Install

In Claude Code 2.1.275 or later:

```
/plugin install pressdraft --marketplace Vector-Vision/pressdraft
```

In older versions:

```
/plugin marketplace add Vector-Vision/pressdraft
/plugin install pressdraft@pressdraft
```

In the Claude app: **+** → **Add plugins**.

## Settings

The installation asks for the required fields. Later: `/plugin` → **Installed** → pressdraft → **Configure options**, or
`/plugin configure pressdraft@pressdraft`. Restart Claude Code after a change.

| Fields | Used for |
|---|---|
| Main site: address, account, application password (required), author (optional) | the target in your profile with this address, whatever its name |
| Test site: the same, all optional | the target at the test address, or a test site on this computer when the address is empty |

The password is sent only to the address next to it, even when a project says something else. The author is the slug of
an existing WordPress user.

| Role of the account | Author of new drafts | Risk |
|---|---|---|
| **Editor** | the user in the author field, set automatically | the account may also edit the posts of others |
| **Author** | always the account itself; the plan skips the author field with a warning, and you set the author in WordPress | safer: the account can change only its own posts |

Never use an administrator.

Then start Claude Code in the folder of your project and ask it to set up your site.

The source code, the full documentation and the limits of the protections are in the repository of this plugin.
