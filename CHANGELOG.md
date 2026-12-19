# Changelog

The versions follow [semantic versioning](README.md#versions). Until 1.0 a minor version may change the interface.

## 0.2.0 – not released yet

- **Required plugin settings for the main site:** address, account and application password. Claude Code in a terminal
  asks for them at a new installation; the Claude desktop app marks the plugin **Needs setup** in Settings → Plugins
  instead. The settings are now called `main_*` and `test_*`; the former `production_*` fields are gone.
  **An update from 0.1.0 does not ask:** open the settings yourself and fill in the new fields.
- **The settings belong to a target by its address**, not by the name `production`: a target called `produkce` or
  `blog` gets them too. The test fields belong to the target at the test address, or to a test site on this computer.
- **Author of new drafts** in the plugin settings, for the main site and the test site. It wins over the variable
  `PRESSDRAFT_<TARGET>_AUTHOR` (new), which wins over `author` in the profile. The plan names the author and refuses one
  that does not exist; with the role Author the plan skips it with a warning, also in the setup.
- Messages and documentation explain the choice between the roles Editor and Author.
- Shorter installation: one command in Claude Code 2.1.275 or later.

## 0.1.0 – not released yet

The first version.

- **Converter:** Markdown to core Gutenberg blocks, with callouts, tabs, accordions and details. Blocks the site does
  not have are replaced.
- **Workflow:** check, plan with a code, upload as a draft, edit of a single block. Edits made in WordPress are
  recognized and kept.
- **Profile** of one or more sites with a JSON schema, and a setup that connects a site and writes it.
- **Checks:** private data in text and scripts, length of the title, required sections, open tasks, scripts from a
  library.
- **Plugin for Claude Code:** MCP server with eight tools, the skill `article`, the agent `editor`, and a marketplace in
  the repository.
- Messages in English and Czech.
- Tested with WordPress 6.2, 6.8 and 7.1.
