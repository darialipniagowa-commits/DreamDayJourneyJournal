# Deploy the journal to RunASP

Use a Node.js website with the HttpPlatform handler. One Node process serves both the published Blazor files and the journal API on the same origin. Node.js is required on the host. Packaging below uses the .NET 10 SDK, Node.js 22+ with npm, and PowerShell.

Download the artifact from **Build RunASP package** and extract it inside the hosting account's `wwwroot`. The top level must contain `web.config`, `journal.mjs`, `node_modules/`, and `site/` with the published `index.html`. Use the RunASP package for updates. A Blazor-only publish can overwrite the root IIS configuration and make `/journal/session` return HTML.

If a previous deployment has `wwwroot/journal-data`, stop the application and back up that folder. Move it to the hosting account's sibling `private/journal-data` directory before restarting. If that destination already has data, keep both copies and identify the current one before replacing anything.

## Publish from Visual Studio

In the RunASP control panel, open this website’s **Git deploy** page and choose **Disable Git deploy** if a repository is connected. This disconnects the site from GitHub and leaves its hosted files in place. Use **RunASP-Folder** below for future releases. The **Build RunASP package** workflow produces a downloadable artifact and does not publish to the website.

Open the Blazor project's **Publish** page, select **RunASP-Folder**, and click **Publish**. The deployable package is in `DreamDayJourneyJournal/bin/Release/RunASP/`. Upload its contents to the hosting account's outer `wwwroot`. The output contains `web.config`, `journal.mjs`, `node_modules/`, and `site/` together. The separate `RunASP-build` folder is the intermediate Blazor output.

To build the package manually from the repo root:

```powershell
$stage = Join-Path ([System.IO.Path]::GetTempPath()) ([System.Guid]::NewGuid().ToString())
dotnet publish DreamDayJourneyJournal/DreamDayJourneyJournal.csproj -c Release -o "$stage/publish"
if ($LASTEXITCODE -ne 0) { throw "Publish failed" }
New-Item -ItemType Directory -Path "$stage/upload/site" -Force | Out-Null
Copy-Item "$stage/publish/wwwroot/*" "$stage/upload/site" -Recurse
Copy-Item server/journal.mjs, server/package.json, server/package-lock.json, server/runasp/web.config "$stage/upload"
npm ci --prefix "$stage/upload" --omit=dev --ignore-scripts
if ($LASTEXITCODE -ne 0) { throw "SMTP dependency installation failed" }
```

Upload the contents of `$stage/upload` to the RunASP website root via SFTP. The root must contain `web.config`, `journal.mjs`, `node_modules/`, and `site/`. IIS picks the Node port.

Configure these environment variables for the website before opening it:

| Variable | Value |
|---|---|
| `JOURNAL_ORIGIN` | Actual public HTTPS origin, with no path, for example `https://your-site.runasp.net`. |
| `JOURNAL_DATA_DIR` | Optional override. Defaults to the hosting account’s sibling `private/journal-data` folder. Any override must be an absolute writable path outside the IIS website root. |
| `JOURNAL_MAIL_FROM` | SMTP sender address. For Gmail, use the same address as the SMTP username. |
| `JOURNAL_SMTP_HOST` | SMTP server, for example `smtp.gmail.com`. |
| `JOURNAL_SMTP_PORT` | `587` for STARTTLS (default) or `465` for implicit TLS. |
| `JOURNAL_SMTP_USER` | SMTP account username. |
| `JOURNAL_SMTP_PASSWORD` | SMTP password or Gmail app password. Enter it in the hosting settings only. |

Restart the site after setting these variables. For Gmail, follow [MonsterASP’s Gmail setup instructions](https://help.monsterasp.net/emails/sending-from-applications/gmail).

Leave the site running as a single instance. Open `/journal/session` on your deployed site and confirm it returns JSON with `enabled: true`. Then request a sign-in link on the welcome page, open the email, and confirm the journal opens and saves changes across a reload.
