# Security

The Room is meant to run on your own computer, bound to `127.0.0.1`.

## Reporting a problem

Please report security problems privately with GitHub's **Report a vulnerability** button (Security tab of this repository), not in a public issue. Include what you found, how to reproduce it, and what it could expose.

## What counts

- An AI reading or writing outside the folders the human picked, deleting anything, or reading `.env*`, `data/` or `room.config.json`.
- API keys or conversation data leaking to the browser, logs or git.
- Ways around `APP_PASSWORD` when it is set.

## What doesn't

Running The Room on the open internet without your own HTTPS and real authentication in front of it is unsupported.
