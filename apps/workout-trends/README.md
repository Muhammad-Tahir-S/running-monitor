# Workout Trends

Local Python report from an Apple Health export, following Alan Couzens' rules (`COUZENS_RULES.md`).

- Start: double-click `Health Report.command`, or `python3 sync_server.py` (serves http://127.0.0.1:8765/).
- Rebuild once: `python3 sync_server.py --build`.
- Tests: `python3 -m unittest discover -s tests`.

The generated report (`workout-trends.html`), `metrics/`, `journal.json` and `sync-state.json` are personal data. They are written here but ignored by git, and automatic commits are off.

## Moving from the old layout

These files used to live at the root of the repository and were committed. Pulling this version removes them from your working copy. To keep your journal and state, copy them over **before** pulling, or restore them afterwards from the last commit that had them:

```bash
cd apps/workout-trends
git show 48d42ef:journal.json > journal.json
git show 48d42ef:sync-state.json > sync-state.json
```

The report and metrics are rebuilt on the next run.
