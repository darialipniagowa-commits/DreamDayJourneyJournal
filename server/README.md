# Dream Day Journey Journal

Install Node.js 22 or later and open the solution in Visual Studio. Select **Dream Day Journal (local)** in the launch profile dropdown and press **F5**. The profile starts the journal server and opens the studio at `http://localhost:3000`. Use a journal name and a test email to create a journal and copy its recovery link. If you also have a terminal instance of the server running on port 3000, stop it before using the profile.

The **http** and **https** profiles start the Blazor frontend for previewing the example. For a terminal-only journal session, run this from the repository root:

```sh
JOURNAL_DEV_MAIL=1 node server/journal.mjs
```

Open http://localhost:3000/studio/. Local development prints sign-in links to the server terminal. Use only test accounts in this mode.

For deployment, run one instance behind HTTPS. Set `JOURNAL_ORIGIN` to the public origin, `PORT` to the server port, and `JOURNAL_DATA_DIR` to a persistent private directory. Back up that directory. For real email, run `npm ci --prefix server --omit=dev --ignore-scripts` and configure the SMTP variables in the [deployment guide](runasp/README.md). Leave `JOURNAL_DEV_MAIL` unset.

To serve the original Blazor photo quest from the same host, publish the existing project and point `JOURNAL_WEB_ROOT` to the published `wwwroot` directory. Serve this directory and the journal API at the root of the configured origin.

```sh
dotnet publish DreamDayJourneyJournal/DreamDayJourneyJournal.csproj -c Release -o publish
JOURNAL_WEB_ROOT=publish/wwwroot node server/journal.mjs
```

The account can open one journal as the owner or as the invited partner. Email links are single-use. The journal saves changes automatically and reports a conflict when another user has saved a newer version. The demo and guest photo quest do not require accounts. The static GitHub Pages deployment can show the demo, while personal accounts require the running server.


## Optional journal support

Set `JOURNAL_REVOLUT_SUPPORT_URL` to your approved, reusable Revolut payment link and restart the server. The welcome page shows the optional support link when configured. Payment takes place at Revolut. Journal features remain free. Leave the variable unset to hide the link.
