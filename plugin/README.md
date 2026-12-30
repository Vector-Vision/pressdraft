# PressDraft – plugin for Claude Code and Codex

Write articles in Markdown and store them as drafts on your WordPress site. Claude checks the article, shows you a plan
and writes only after you have approved it. Nothing is ever published: you do that in WordPress.

The plugin contains

- the MCP server `pressdraft` with ten tools, from the setup of a site and the anonymization of images to the edit of a
  single block,
- the skill `/pressdraft:article`: from source material to a draft, with the style guide of your site and anonymization,
- the agent `pressdraft:editor` for checking and uploading finished articles.

## What you need

- Node.js 22 or newer on the `PATH`. Nothing is installed or downloaded when the plugin runs.
- A WordPress account with the role **Editor** or **Author**. Its application password comes from an approval in
  WordPress during the setup; you do not make or copy it.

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

## Codex (the ChatGPT app)

The folder holds a second manifest, `.codex-plugin/plugin.json`, with the server configuration `.codex-mcp.json`;
Codex finds it through `.agents/plugins/marketplace.json` of the repository. In the ChatGPT app, add a marketplace of
plugins with the source `Vector-Vision/pressdraft` on the page of plugins and install PressDraft from its catalog; or in
a terminal:

```
codex plugin marketplace add Vector-Vision/pressdraft
codex plugin add pressdraft@pressdraft
```

Codex has no settings form; the address of the site is named in the conversation ("Set up my WordPress site …"),
and the setup asks who the author of new drafts is.
The tools take the working folder of the conversation as the project. More in
[getting started](../docs/getting-started.md#chatgpt-codex).

## Settings

- **Claude app (desktop):** the installation opens no form. Open **Settings → Plugins → PressDraft → Settings** (marked
  **Needs setup**), enter the address and click **Save**. New sessions use the values.
- **Claude Code in a terminal:** `/plugin install` asks for the address. Later: `/plugin` → **Installed** →
  PressDraft → **Configure options**, or `/plugin configure pressdraft@pressdraft`. Restart Claude Code after a change.
- **An update from 0.1.0** asks for nothing: open the settings yourself and fill in the new fields.

| Fields | Used for |
|---|---|
| Main site: address (required: without it Claude Code does not start the tools); account, application password, author (optional) | the target in your profile with this address, whatever its name |
| Test site: the same, all optional | the target at the test address, or a test site on this computer when the address is empty |

Leave account and password empty: the setup opens the approval in WordPress and stores the password in the password
store of your system, for that site only. Filled in, the fields win over the stored password. A password is sent only
to the address it belongs to, even when a project says something else. The author is the slug of
an existing WordPress user.

| Role of the account | Author of new drafts | Risk |
|---|---|---|
| **Editor** | the user in the author field, set automatically | the account may also edit the posts of others |
| **Author** | always the account itself; the plan skips the author field with a warning, and you set the author in WordPress | safer: the account can change only its own posts |

Never use an administrator.

Then start Claude Code in the folder of your project and ask it to set up your site.

## Uninstall

First ask Claude to forget the stored password of your site (the tool `forget_password`). Then `/plugin uninstall
pressdraft@pressdraft`, and `/plugin marketplace remove pressdraft` for the marketplace. The uninstall keeps settings
you filled in, in the configuration of Claude Code. To make the password useless, revoke it in WordPress: **Users >
Profile > Application Passwords**.

A step-by-step guide from the installation to the published article, in English and Czech, the full documentation and
the limits of the protections are in the repository of this plugin (`docs/getting-started.md`, `docs/zaciname.md`).
