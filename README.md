# PressDraft

Write articles in Markdown and store them as **drafts** on your own WordPress site, with Claude Code, with Codex in the ChatGPT
app, with Claude Desktop or NEXI Studio, or from your own program. Before every write you see a plan and approve it. Nothing is ever published: you do that in WordPress.

> **Status: early development**, version 0.6.2. Tested with WordPress 6.2, 6.8 and 7.1 on Windows. Nothing is
> published to npm yet.

**Start here:** [Getting started](docs/getting-started.md) · [Začínáme (česky)](docs/zaciname.md)

## How it works

You work in one folder on your computer, the project. Put your notes, scripts and screenshots into its `inbox/`, and
ask Claude for an article. Claude proposes an outline, writes the article in the style of your site, makes anonymized
copies of scripts and images, checks the article and shows you a plan. After you approve the plan, the article is
stored in WordPress as a draft. You proofread and publish it there; edits you make in WordPress are never overwritten.

What you get:

- a **plugin for Claude Code and for Codex** (the ChatGPT app) with an MCP server of ten tools, the skill `/pressdraft:article` (from source material
  to a draft) and the agent `pressdraft:editor` (checking, uploading, single edits); images are anonymized by the
  plugin itself, nothing else has to be installed,
- a **package `.mcpb`** for Claude Desktop and NEXI Studio with the same tools, plus `guide`, `read_file` and
  `write_article` for apps without access to files,
- a **library** for Node.js without dependencies, and a small command line program for the setup of a site.

## Where your data goes

- **To the AI model:** everything the assistant reads for an article: the source material in `inbox/` and `source/`,
  the original images, the style guide and the anonymization rules with the names listed there. With Claude or ChatGPT
  that means the provider of the model; with a model that runs on your computer (possible in NEXI Studio) it stays there.
- **To your WordPress:** the draft with its texts and the images the article uses, after you approved the plan.
- **On your disk:** the project with the originals. PressDraft itself contacts no address but that of your site.

**Anonymization protects what goes to the website, not what the model reads.** Black out or leave out what the model must
not see *before* you put it into `inbox/`. More: [security](SECURITY.md#where-your-data-goes).

## Install the plugin

You need Claude Code and **Node.js 22 or newer** on the `PATH`. The server is a single file in the plugin.

In Claude Code 2.1.275 or later, one command:

```
/plugin install pressdraft --marketplace Vector-Vision/pressdraft
```

In older versions, two:

```
/plugin marketplace add Vector-Vision/pressdraft
/plugin install pressdraft@pressdraft
```

In the Claude app you can also add it with **+** → **Add plugins** once the marketplace is added. Then enter the
address of your site in the settings; that is the only required field.

- **Claude app:** the installation opens no form. Open **Settings → Plugins → PressDraft → Settings** (marked **Needs
  setup**), enter the address and click **Save**.
- **Claude Code in a terminal:** `/plugin install` asks for it. Later: `/plugin` → **Installed** → PressDraft →
  **Configure options**, or `/plugin configure pressdraft@pressdraft`.

New sessions use the settings. You do not copy any password: the first setup opens WordPress in your browser, you
approve the connection there, and PressDraft keeps the application password in the password store of your system
(Windows Credential Manager, the macOS keychain, the Secret Service on Linux), for that site only. What each field means, which role the account should have, and the requirements of
your WordPress are in [getting started](docs/getting-started.md#2-prepare-wordpress). To try the plugin from a copy on
your disk: `claude --plugin-dir ./plugin`; it is then called `pressdraft@inline`, and its address is set with
`/plugin` → PressDraft → **Configure options**, or before the start with
`claude --plugin-dir ./plugin plugin configure pressdraft@inline --values-stdin` and the JSON
`{"main_site": "https://blog.example.org"}` on stdin. Without the address Claude Code does not start its tools.

### Codex (the ChatGPT app)

The same plugin, with its own manifest for Codex. In the ChatGPT app, on the page of plugins, add a marketplace with
the source `Vector-Vision/pressdraft` and install PressDraft from its catalog. Or in a terminal:

```
codex plugin marketplace add Vector-Vision/pressdraft
codex plugin add pressdraft@pressdraft
```

Codex has no settings form: in a new conversation in the folder of your site, say "Set up my WordPress site
https://blog.example.org for PressDraft". The approval in WordPress works as in Claude Code, and Codex asks you who
the author of new drafts is. The approval that counts is the plan in the conversation: the desktop app may let an AI
reviewer approve the tools instead of asking you. Tried in the ChatGPT app on Windows; details and what is not tried
yet: [getting started](docs/getting-started.md#chatgpt-codex).

### Claude Desktop and NEXI Studio

Download `pressdraft-<version>.mcpb` from the
[latest release](../../releases/latest) (or build it yourself with
`npm run mcpb`). Install it in Claude Desktop under **Settings → Desktop app**, **Manage** next to Extensions,
**Advanced settings → Install Extension…**, or import it in NEXI Studio with **Importovat .mcpb…** on the screen
**MCP servery**. It asks for the folder for articles and the address of the site; the password comes by the approval in
WordPress. Tried in the window of both apps on Windows; details:
[getting started](docs/getting-started.md#claude-desktop-and-nexi-studio-the-package).

## Update and uninstall

**Update:** `/plugin` → **Installed** → PressDraft → **Update now**, or `claude plugin update pressdraft@pressdraft`;
the new version is used from the next session on. Plugins from this marketplace are not updated automatically unless
you switch auto-update on for it under `/plugin` → **Marketplaces**
([source](https://code.claude.com/docs/en/discover-plugins)). Read the [changelog](CHANGELOG.md) after an update.

**Uninstall:** first say "Forget the stored password of my site" (the tool `forget_password` deletes it from the
password store of your system), then `/plugin uninstall pressdraft@pressdraft`, and `/plugin marketplace remove
pressdraft` for the marketplace. Settings you filled in stay in the configuration of Claude Code. Revoke the password
in WordPress too (**Users → Profile → Application Passwords**).

## Documentation

| Document | For |
|---|---|
| [Getting started](docs/getting-started.md), [Začínáme](docs/zaciname.md) | everybody: from the installation to the published article, troubleshooting |
| [Reference](docs/reference.md) | the tools, the profile, the header of an article, the Markdown, what is guaranteed |
| [Security](SECURITY.md) | passwords, risks and what the plugin does not protect |
| [For programmers](docs/library.md) | the library, the command line program, the server in other programs, development |
| [Changelog](CHANGELOG.md) | what changed in each version |

The software comes **without any warranty**, see the [license](LICENSE). Try it on a WordPress you own where
experiments do no harm, and have a backup of your site.

## License

[MIT](LICENSE)

This project is not affiliated with or endorsed by the WordPress Foundation.
