# Security

## Reporting a problem

Please do not open a public issue. Use "Report a vulnerability" on the Security tab of the GitHub repository, so that
only the maintainer sees the report. Describe what happens, the version, and how to repeat it. Do not send passwords or
data of a real site. This is a project of one person in their free time; there is no guaranteed time to answer.

Only the latest version gets fixes.

## What the tool protects

- **It writes drafts only.** No other status is ever sent for a new or updated post. A published, scheduled or private
  post is never overwritten as a whole; only single blocks of it can be changed.
- **Every write needs the code of a plan.** The plan is made again before the write. If the article or the post has
  changed since, nothing is written.
- **Edits made in WordPress are not overwritten.** The MCP server has no parameter for it.
- **A password goes to one site only.** It is sent to the address in `PRESSDRAFT_<TARGET>_SITE` (in the plugin: the
  field next to the password) and nowhere else, over https, and redirects are not followed. The MCP server insists on
  that address for every site that is not on your computer. So a project from somebody else cannot redirect your
  password with its own profile.
- **Passwords are not printed or saved.** They are read from the environment, removed from error messages, and a
  profile that contains one is refused.
- **Articles come from the project only.** They are chosen by name, images must be in the folder of the article,
  and folders outside the project are refused. The setup creates files in the project only.
- **Images are copied, never changed.** `redact_image` reads an image from the folder of the article and writes the
  anonymized copy to its `images/` folder only, encoded anew without metadata. It never replaces the original, refuses
  paths outside the folder of the article, and does not contact WordPress.

## What it does not protect

- **It cannot know whether a person approved a plan.** The plan code proves that the plan is current, not that somebody
  read it. The skill and the instructions of the server tell Claude to ask; the sure way is the permission prompt of
  Claude Code. Do not allow `upload_draft` and `edit_block` permanently, and do not run them in a mode without prompts.
- **Claude can do more than these tools.** If it may run commands, it could reach your site in another way. The role of
  the WordPress account is the real limit. Never use an administrator. The role Author is the safest that works: such an
  account can change only its own posts. The role Editor lets the tool set another author, but the account may then
  also edit the posts of others. Note that WordPress lets an Author publish their own posts; the role Contributor cannot, but it cannot upload images either, so the tool does not
  work with it.
- **The edit of a block in a published post is public at once.** WordPress keeps the previous version as a revision,
  unless the site has revisions switched off.
- **The scan for private data finds only what its rules describe.** Images are not examined at all. `redact_image`
  covers exactly the areas it is given; whether they are the right ones, a person has to see by looking at every copy.
- **The plugin settings are as safe as your Claude Code configuration.** Claude Code keeps sensitive settings in the
  keychain on macOS. On Windows and Linux they are in the file `.credentials.json` in its configuration folder, readable
  by programs that run under your account. Revoke the application password in WordPress (Users > Profile) when a computer
  is lost; your login password is not affected.
- **Text can contain instructions.** Source material, articles and posts may come from others. The server tells Claude to
  treat them as content, which lowers the risk but does not remove it. Read the plan before you approve it.

## The bundled server

`plugin/server/pressdraft-mcp.mjs` is built from `src/` and the packages in `THIRD-PARTY-LICENSES.txt`. The continuous
integration builds it again and fails when the committed file differs. To check it yourself: `npm ci`, then
`npm run bundle:check`.
