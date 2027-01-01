# Security

## Reporting a problem

Please do not open a public issue. Use "Report a vulnerability" on the Security tab of the GitHub repository, so that
only the maintainer sees the report. Describe what happens, the version, and how to repeat it. Do not send passwords or
data of a real site. This is a project of one person in their free time; there is no guaranteed time to answer.

Only the latest version gets fixes.

## Where your data goes

| Where | What | When |
|---|---|---|
| **The AI model** of the app you use | everything the assistant reads: the source material in `inbox/` and `source/`, **the original images**, the articles, the style guide, **the anonymization rules with the exact names listed in them**, what the tools return about your site (categories, authors, differences in posts), and the conversation | as soon as the assistant reads it, before anything is anonymized |
| **Your WordPress** | the draft: title, excerpt, text, categories, tags, author, and the images the article uses | after you approved the plan |
| **Your disk** | the whole project with the originals; the application password is in the password store of the system | always |

- With Claude and ChatGPT the model runs at its provider, so this data leaves your computer. How long it is kept and whether
  it is used for training is decided by the terms of the provider and the settings of your account, not by PressDraft. With
  a model that runs on your computer (possible in NEXI Studio) it stays there.
- **Anonymization protects what goes to the website, not what the model reads.** The model has to read the original to
  find what to replace, and the rules to know what to look for.
- So black out, crop or leave out what the model must not see **before** you put it into `inbox/`: passwords, keys, personal
  data of others, secrets of a customer. Instead of an exact secret name, a pattern in the rules may be enough. If you
  work with data of other people or of a company, check first whether you may give it to the provider.
- PressDraft itself contacts only the address of your site and `127.0.0.1` on your computer. It has no telemetry.

## What the tool protects

- **It writes drafts only.** No other status is ever sent for a new or updated post. A published, scheduled or private
  post is never overwritten as a whole; only single blocks of it can be changed.
- **Every write needs the code of a plan.** The plan is made again before the write. If the article or the post has
  changed since, nothing is written. This holds for a test site and for the test draft of the setup too: `setup` returns
  its plan and writes no post, and a test article somebody changed is not planned by it. That a site is called a test
  site switches no protection off. (In a terminal, `init` shows the plan and uploads only after a yes.)
- **Edits made in WordPress are not overwritten.** The MCP server has no parameter for it.
- **A password goes to one site only.** It is sent to the address in `PRESSDRAFT_<TARGET>_SITE` (in the plugin: the
  field next to the password; for a stored password: the site it was approved for) and nowhere else, over https, and redirects are not followed. The MCP server insists on
  that address for every site that is not on your computer. So a project from somebody else cannot redirect your
  password with its own profile.
- **Passwords are not printed or written to files.** They come from the plugin settings, the environment or the
  password store of the system, in this order; half a login (a password without an account, or the reverse) is not used,
  the stored one of the same site takes its place with a notice, but never one of another account than the one named.
  Passwords are removed from error messages, and a profile that contains one is
  refused.
- **Where the setup keeps a password, and why.** Without a password in the settings, the setup asks WordPress for one:
  the user approves the connection on the page of the site, and WordPress 7.0 or newer sends the password to a
  receiver of PressDraft on `127.0.0.1` (older versions: the user pastes it into a form of that receiver). The receiver
  listens on the loopback address only, on a random port, needs a random token, accepts one password for the expected
  site, and closes after it or after 30 minutes. The password is then stored in the password store of the system, as
  the item `pressdraft:<address of the site>`: Windows Credential Manager (generic credential, this user on this
  computer), the macOS login keychain, or the Secret Service on Linux. The store encrypts it for your account, no file of
  the project contains it, and it is handed to the store through stdin, never as an argument other programs could see.
  `forget_password` deletes it. An administrator account is refused, and the password it was given is revoked at once.
  Until the account is checked, a received password is kept only in the memory of the running server (at most
  30 minutes), so that a slow answer of the site does not make the user approve again; it is stored right after the
  check, before the site is read. A password WordPress does not accept is dropped.
  The 30 minutes of the receiver add little risk: it answers only on the loopback address of this computer, only with
  the random token from the link, and takes one password for the expected site only.
- **The address with the password is removed from the browser history** by the page of the receiver; a private window
  keeps no history at all.
- **The folder of the project is checked.** With Claude Code it is the folder of the session; a call cannot move it.
  Codex starts the server in the folder of the plugin and names the working folder of the conversation with every
  call; PressDraft takes that, or the argument `project`. A folder must be absolute and exist, and the folder of the
  plugin, the home folder and the root of a drive are refused. The plan code contains the folder of the article, so
  an approved plan does not fit an article of another project.
- **A password belongs to its address, in every app.** A stored password is read only for the address it was
  approved for, and the address of the target must match it before the password is sent; Codex changes nothing
  about that.
- **A slow site cannot make the tool write twice.** Work that outlasts a call goes on in the server, and asking
  again waits for it instead of starting it again.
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
- **A stored password is as safe as your account on this computer.** Programs that run under your account can ask the
  password store for it. Revoke the application password in WordPress when you no longer use it.
- **The plugin settings are as safe as your Claude Code configuration.** Claude Code keeps sensitive settings in the
  keychain on macOS. On Windows and Linux they are in the file `.credentials.json` in its configuration folder, readable
  by programs that run under your account. Revoke the application password in WordPress (Users > Profile) when a computer
  is lost; your login password is not affected.
- **Text can contain instructions.** Source material, articles and posts may come from others. The server tells Claude to
  treat them as content, which lowers the risk but does not remove it. Read the plan before you approve it.

## Claude Desktop and NEXI Studio

- The package has no field for a password. The password comes by the approval in WordPress and goes to the password
  store of the system, as described above.
- **The helper of the approval** (only where the app ends the server after each answer, as NEXI Studio does): the same
  server file, started as a process of its own. It gets the request through stdin, never as an argument; listens on
  `127.0.0.1` only, on a random port, with a random token; takes one password for the expected site; and ends after
  it, after a rejection, after 30 minutes or when `forget_password` asks. Its state is the item
  `pressdraft:approval:<address>` of the password store, encrypted like the password: first the port and the token,
  then the received password, until the next `setup` checks the account. Then an administrator is refused and the
  password revoked, a password WordPress does not accept is dropped, and an accepted one moves to
  `pressdraft:<address>`. If no `setup` comes, the received password stays in that item; `forget_password` deletes it.
- **The files of the project** are reached in the package through `read_file` and `write_article` only, and only
  inside the folder for articles (see the [reference](docs/reference.md)). Links out of it are refused, the profile
  and the state of an article are never written, and a file changed since it was read is not overwritten.
- NEXI Studio passes the server only a safe set of environment variables and the two settings, so credentials in the
  environment do not reach it there.
- The package is not signed. Install only a file you built, or took from this repository.

## Codex

- Codex passes only a few environment variables to the server (e.g. `PATH`, `SYSTEMROOT`, `USERPROFILE`, `TEMP`)
  and those its configuration names; credentials in other environment variables do not reach it. The plugin names
  `PRESSDRAFT_TIMEOUT_SECONDS`, `PRESSDRAFT_PASSWORD_STORE` and, for the Secret Service and the browser on Linux,
  `DBUS_SESSION_BUS_ADDRESS`, `XDG_RUNTIME_DIR`, `DISPLAY` and `WAYLAND_DISPLAY`.
- The server runs outside the sandbox of Codex, like the servers of other plugins: it can open the browser, listen on
  `127.0.0.1` and call the password store. What it writes is limited by its own checks above.
- Tools without `readOnlyHint`, like the write tools of PressDraft, need an approval in Codex. Who gives it is a
  setting of Codex (`approvals_reviewer`): the user, or an AI reviewer ("auto_review", the default of the desktop
  app), which may approve without asking anybody. So PressDraft does not rely on that approval: an upload needs the
  plan code of a plan, and the plan is shown and approved in the conversation.
- The working folder comes from `_meta` of the call (`codex/sandbox-state-meta`), which OpenAI does not document.
  If Codex stops sending it, the tools ask for the argument `project` instead of guessing.

## The bundled server

`plugin/server/pressdraft-mcp.mjs` is built from `src/` and the packages in `THIRD-PARTY-LICENSES.txt`. It is
built again and compared before a push, on the computer of the developer; the continuous integration does the same for a
main version (such as 1.0.0) and when it is started by hand. To check it yourself: `npm ci`, then `npm run bundle:check`.
