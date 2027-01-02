# Contributing to Voltius

Contributions of any size are welcome, from bug fixes to new features.

Everyone taking part in this project is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Reporting issues

- Search existing issues before opening a new one.
- Include your OS, Voltius version, and steps to reproduce.
- For security vulnerabilities, **do not open a public issue**. See [SECURITY.md](SECURITY.md) for how to report them.

## Development setup

See [docs/development.md](docs/development.md).

## Commit messages

Use the format `type: short description`, for example:

- `fix: prevent crash when vault is empty`
- `feat: add process manager keyboard shortcuts`
- `chore: update russh to 0.61`

Common types: `feat`, `fix`, `refactor`, `chore`, `docs`, `perf`, `style`. Keep the subject line under 72 characters.

## Submitting a pull request

1. Fork the repo and create a branch from `dev`.
2. Keep each PR to one logical change.
3. Before opening a PR, make sure the following all pass with no additional warnings:
   - `cargo fmt` and `cargo clippy`
   - `cargo build`
   - `pnpm run build`
4. Add tests for new features, and for a bug fix a test that fails without it. See [Run the tests](docs/development.md#run-the-tests). If something can't be tested automatically, say in the PR how you checked it.
5. If your change affects behavior, update the README or the matching page in `docs/`.
6. Open a PR targeting `dev` with a clear description of what and why.

**Review times:** This project is built in my free time with the goal of eventually going full-time on it. I'll do my best to review PRs promptly, but response times will vary depending on my availability and the number of open PRs. I appreciate your patience.

## Code style

- Rust: `cargo fmt` and `cargo clippy` must pass before submitting.
- If you need a new dependency, open an issue first so we can discuss it.

## Plugins

Plugins live in the [marketplace repo](https://github.com/VoltiusApp/marketplace) and are licensed under MIT. See that repo for plugin development guidelines.
