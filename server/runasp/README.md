# Deploy the journal to RunASP

Use a Node.js website with the HttpPlatform handler. One Node process serves both the published Blazor files and the journal API on the same origin. Node.js is required on the host. Packaging below uses the .NET 10 SDK and PowerShell.

From the repo root, use a fresh staging directory:

```powershell
$stage = Join-Path ([System.IO.Path]::GetTempPath()) ([System.Guid]::NewGuid().ToString())
dotnet publish DreamDayJourneyJournal/DreamDayJourneyJournal.csproj -c Release -o "$stage/publish"
if ($LASTEXITCODE -ne 0) { throw "Publish failed" }
New-Item -ItemType Directory -Path "$stage/upload/site" -Force | Out-Null
Copy-Item "$stage/publish/wwwroot/*" "$stage/upload/site" -Recurse
Copy-Item server/journal.mjs, server/runasp/web.config "$stage/upload"
```

Upload the contents of `$stage/upload` to the RunASP website root via SFTP. The root must contain `web.config`, `journal.mjs`, and the `site` folder. IIS picks the Node port.

Configure these environment variables for the website before opening it:

| Variable | Value |
|---|---|
| `JOURNAL_ORIGIN` | Actual public HTTPS origin, with no path, for example `https://your-site.runasp.net`. |
| `JOURNAL_DATA_DIR` | Absolute writable path in persistent storage outside the IIS website root. Keep it across deployments and back it up. |
| `JOURNAL_MAIL_FROM` | Sender email on a domain verified with Resend. |
| `JOURNAL_RESEND_API_KEY` | Resend sending API key. Store it in the hosting settings. |

Leave the site running as a single instance. Open `/journal/session` on your deployed site and confirm it returns JSON with `enabled: true`. Then request a sign-in link on the welcome page, open the email, and confirm the journal opens and saves changes across a reload.
