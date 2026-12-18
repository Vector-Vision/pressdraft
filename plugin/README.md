# pressdraft – plugin for Claude Code

Write articles in Markdown and store them as drafts on your WordPress site. Claude checks the article, shows you a plan
and writes only after you have approved it. Nothing is ever published: you do that in WordPress.

The plugin contains

- the MCP server `pressdraft` with eight tools, from the setup of a site to the edit of a single block,
- the skill `/pressdraft:article`: from source material to a draft, with the style guide of your site and anonymization,
- the agent `pressdraft:editor` for checking and uploading finished articles.

## What you need

- Node.js 22 or newer on the `PATH`. Nothing is installed or downloaded when the plugin runs.
- A WordPress account with the role **Author** and an application password for it.

## Install

```
/plugin install pressdraft --marketplace <owner>/pressdraft
```

Replace `<owner>` with the GitHub account the repository is in.

## Settings

Claude Code asks for them when you install the plugin; `/plugin configure pressdraft` opens them again. Restart Claude
Code after a change.

| Fields | Used for |
|---|---|
| Production: site, user, application password | the target `production` in your project |
| Test: site, user, application password | the target `test`; the site may stay empty for a WordPress on this computer |

The password is sent only to the site written next to it, even when a project says something else.

Then start Claude Code in the folder of your project and ask it to set up your site.

The source code, the full documentation and the limits of the protections are in the repository of this plugin.
