# running-monitor

Two separate apps that read Apple Health exports.

| App | What it is | Runs |
|---|---|---|
| [`apps/recovery-monitor`](apps/recovery-monitor) | React app: finds which recovery markers respond to your training, how many easy days you need, today's advice and plan tracking. Accounts and sync through Supabase. | In the browser; hosted on Cloudflare Pages |
| [`apps/workout-trends`](apps/workout-trends) | Python report built on Alan Couzens' rules (`COUZENS_RULES.md`): efficiency, decoupling, volume, records, journal. | Locally: double-click `Health Report.command` |

Each app has its own dependencies and tests; nothing is shared between them yet.

## Personal data stays out of this repository

The repository is public. Health data is never committed:

- Recovery Monitor stores each user's results in their own rows in Supabase, behind row-level security.
- Workout Trends writes its report, metrics, journal and sync state next to its code, and `.gitignore` keeps them out of git. Its automatic git commit is switched off (`server.auto_commit` in `config.json`).
