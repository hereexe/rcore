# rcore

- Build with `npm ci` and run `npm test`. Tests use disposable repositories under the ignored root tmp/.
- Keep runtime skills in skills/ only. Never edit user-level skills, settings or agent stores.
- Preserve owner-only acceptance, the two-review limit, and fail-closed verification. Do not retry unknown external effects.
- Keep documentation in docs/ and setup instructions in README.md. Do not publish temporary artifacts.
- Use feature branches and PRs. Never push directly to main.
