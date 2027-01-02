# Changelog

All notable changes to `@testingbot/cli` are documented here. Releases are published to npm from GitHub releases.

## Unreleased

### Added

- `TESTINGBOT_KEY` and `TESTINGBOT_SECRET` are accepted as credentials, as in the other TestingBot tools. `TB_KEY` and `TB_SECRET` win when both pairs are set.
- Jenkins: the repository URL, branch, commit and pull request are detected and sent as run metadata, as for the other CI systems. On a pull request the PR's head commit is used, not the merge commit Jenkins makes.
- `testingbot maestro --env-file <path>` and `--secret-env-file <path>` (repeatable): read `--env` and `--secret-env` variables from a `.env` file. The flags win over the files. In `.testingbot.yml` the paths are relative to that file.
- `testingbot init --ci gitlab` and `--ci jenkins` write a pipeline that runs the tests and publishes the JUnit report. Each goes in a file of its own, so an existing `.gitlab-ci.yml` or `Jenkinsfile` is never changed.
- `maestro`, `espresso` and `xcuitest` check before uploading, and with `--dry-run`, that the app can run on the requested device: the CPU architectures of an APK, and device versus simulator builds for iOS. Only combinations that cannot work are refused. `TESTINGBOT_SKIP_APP_CHECK=1` turns it off.
- `maestro` checks the flows before uploading, and with `--dry-run`: invalid YAML, misspelled commands and properties, missing properties and invalid values are all listed with file, line and column. `TESTINGBOT_SKIP_FLOW_CHECK=1` turns it off.

### Changed

- `--dry-run` and `--debug` show `***` for every environment variable value (`-e`, `--test-env` and `--app-env`, not only `--secret-env`), so a password passed the wrong way doesn't end up in CI logs.

### Fixed

- `--download-artifacts` and `testingbot artifacts`: files are streamed to disk, and a download only fails when no data arrives for 60 seconds. Before, each file was held in memory and given up on after 60 seconds in total, so a long video on a slow connection never downloaded.
- Windows: links are opened without going through `cmd`, which could run part of a URL with special characters as a command.
- Updated dependencies with known vulnerabilities, including axios, ws, js-yaml and minimatch.

## 1.7.0 - 2026-12-16

### Added

- `--no-tunnel` for `maestro`, `espresso` and `xcuitest`: sends `tunnel: false`, so the run is not routed through a TestingBot Tunnel even when one is running on your account (for example one kept up for web tests). Cannot be combined with `--tunnel-identifier`.

### Fixed

- `maestro --config <file>`: the config is now zipped as `config.yaml` at the root of the flows, whatever its name or location. Before, Maestro ran a config such as `ci-config.yaml` as a flow ("Config Field Required") and ignored its `includeTags`.
- `espresso`: a run that fails before it gets a device now prints the reason (for example no device became available) instead of an empty test report.

### Security

- Dependency updates clear the open advisories for `ws` (memory exhaustion DoS, used by the live-update connection), `glob`, `minimatch`, `semver` and `cross-spawn`. `npm audit` reports no vulnerabilities.

## 1.6.0 - 2026-11-23

### Added

- `testingbot init`: detects the app, Maestro flows or test app and a device, and writes `.testingbot.yml` so `testingbot maestro` (or `espresso` / `xcuitest`) runs with no arguments. `--ci github` also writes a GitHub Actions workflow.
- `.testingbot.yml`: per-project defaults for any `maestro`, `espresso` and `xcuitest` option, found in the current or a parent directory. The command line always wins; credentials are refused. `TESTINGBOT_CONFIG` selects another file or `none`.
- `testingbot doctor`: checks CLI and Node.js versions, credentials, account, API reachability and proxy, `.testingbot.yml` and shell completion, and says what to fix (`--json` for support).
- `testingbot completion bash|zsh|fish`: Tab-completes commands, options, values, and device names and OS versions from the cached device catalog.
- `--device` / `--device-matrix` names and versions are checked against the device catalog before uploading, with "did you mean" suggestions. Wildcards and regexes are not checked; `TESTINGBOT_SKIP_DEVICE_CHECK=1` skips it.
- End-of-run summary for every framework: verdict, a row per device, flaky flows (passed on retry), slowest flows, and the next commands (`testingbot rerun`, `testingbot artifacts`, dashboard links). Espresso and XCUITest now link to their dashboard pages, also in `--json` (`url`).
- Clickable links (OSC 8) where the terminal supports them, and a desktop notification or bell when a run of over a minute ends (`TESTINGBOT_NOTIFY=0` turns it off).
- Keys during a live run: `o` opens the dashboard, `d` detaches and leaves the runs going. They are off when the CLI runs in the background (`… &`), so the shell no longer suspends it, and `TESTINGBOT_KEYS=0` turns them off.
- Tab/taskbar progress (OSC 9;4) in Windows Terminal, Ghostty and iTerm2.
- `testingbot whoami` shows concurrency meters; `testingbot list` shows relative times and colours running projects; `testingbot devices --real` colours availability.
- Grouped `--help` (App & tests, Device, Choosing tests, Running, Reports & artifacts, CI, Output, Authentication) with examples; root commands grouped by purpose.
- Hidden flag aliases so a flag learned on one command works on the others: `--device-version`, `--platform-version` and `--locale` for `maestro`; `--device-version` and `--device-locale` for `espresso` and `xcuitest`.
- `testingbot maestro --max-failures <n>`: TestingBot stops each run once n flows (shards, when sharded) have failed and does not run the rest (the run's `failFast` API parameter). Enforced server-side, so it works with `--async`.
- `testingbot xcuitest`: `--only-testing` and `--skip-testing` choose which tests run (`TestClass` or `TestClass/testMethod`, comma-separated, repeatable). `--test-env KEY=VALUE` / `--test-arg` pass environment variables and launch arguments to the test runner process, `--app-env KEY=VALUE` / `--app-arg` to the app under test. Invalid identifiers or variable names fail before anything is uploaded.
- `testingbot failed-tests <build>`: prints the names of the failed tests of a Selenium/Appium build, one per line (`--json` for id, session ID, browser and OS), so CI can run only those again. Builds are addressed by name or numeric ID.
- `testingbot upgrade`: updates the CLI the way it was installed (npm, pnpm, yarn or bun). For a project dependency, npx or a source checkout it prints the command to run instead; `--dry-run` only shows it. The update notice and `doctor` now point to it.
- Short locale codes: `--locale` / `--device-locale` accept `de`, `de-DE`, `de_de` or the three-letter `deu` and send `de_DE` (Maestro, Espresso). For XCUITest, `de_AT` becomes region `AT` with language `de`, unless `--language` is given.
- Starting a run survives a lost answer: when the start request gets no response (dropped connection, timeout, or a 502/503/504), the CLI checks whether the runs started before sending it again, so a network blip neither fails the job nor starts the runs twice. Every attempt carries the same `Idempotency-Key` header.
- `testingbot artifacts --flow <names>` and `--run <runIds>` download the files of some flows or runs only: every attempt of the named flows, without the run-wide video, logs and combined report.

### Changed

- The full banner shows once per new version; after that a one-line header (`TESTINGBOT_BANNER` overrides). It mentions `.testingbot.yml` when one is in use.
- Reusing an unchanged app is shown as "✔ App unchanged since its last upload: reusing it (skipped 48 MB)".
- The update notice is one line at the end of the command, at most once a day, and the CLI also checks npm in the background once a day (`TESTINGBOT_NO_UPDATE_CHECK=1` turns it off). It no longer interrupts a running test.
- Errors and warnings are printed without a timestamp and start with `✘` / `⚠`; multi-line messages are indented. Our own errors no longer repeat the command name (`Maestro error: …`).
- `--download-artifacts failed` keeps only the failed flows of a failed Maestro run, instead of every flow in it.

### Fixed

- Maestro: the live table no longer duplicates its header and loses rows when a failure adds the "Fail reason" column on terminals narrower than ~135 columns; fail reasons are cut to fit the line.
- Maestro: flows reported as `FAILED` (not only `DONE` without success) show their fail reason in the table.
- Maestro: in CI and other non-interactive output the flow table is an append-only log (one line per finished flow, every flow listed) instead of cursor movements and spinner frames.
- Espresso / XCUITest: a finished run that failed was shown as "✔ Test has finished running"; it now shows ✘ / ✔ by its result.
- `.testingbot.yml` no longer clashes with or overrides the command line: a flag such as `--app-binary-id`, `--device-matrix`, `--device-model` or an app file argument now replaces the config keys that mean the same thing, instead of failing or silently losing.

## 1.5.0 - 2026-11-05

### Added

- `testingbot rerun --id <projectId>`: re-runs flows of an earlier Maestro project on the same devices, without uploading anything again. By default every failed flow is re-run. `--run <runIds>` limits it to some runs (devices), and `--flow <names>` picks flows by name or ID, even ones that passed. Each flow runs again as a new attempt inside its original run, so the dashboard and reports show the latest result. The live table, exit code, `--report` and `--download-artifacts` cover only the re-run runs. `--async` queues the re-run and exits. Ctrl-C detaches without cancelling.
- Proxy support: `--proxy <url>` on every command, or `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` with `NO_PROXY`. API calls, uploads, the live-updates WebSocket, the tunnel download and the tunnel itself go through it (HTTPS via CONNECT). Before, behind a proxy the pre-flight connectivity check failed with "No internet connection", and axios sent HTTPS requests to the proxy without CONNECT.
- Job summary and annotations in CI: in GitHub Actions a results table is appended to `$GITHUB_STEP_SUMMARY` and every failed flow or run gets an `::error` annotation; in Azure Pipelines the table is attached to the build and failures are logged as errors. For `maestro`, `espresso`, `xcuitest` and `status`. `TESTINGBOT_CI_SUMMARY=0` turns it off.
- `testingbot maestro --cancel-previous`: before starting, cancels your queued or running runs of the same repository and branch or pull request from an earlier commit (`cancelPrevious` on the run API). Runs on the same commit are left alone.
- `testingbot maestro` detects the repository URL, branch, commit and pull request in GitHub Actions, GitLab CI, Bitbucket Pipelines, Azure Pipelines and CircleCI and sends them as run metadata (`repoUrl` is new), so the dashboard can link to the commit and PR on any Git host. On a GitHub pull request the PR's head commit is used, not the merge commit. Explicit flags win.
- `testingbot espresso` and `testingbot xcuitest` take the same CI/CD metadata as `maestro`: `--branch`, `--pr-url`, `-m/--metadata` and the CI environment detection, through one shared code path.
- `--retry <count>`, `--download-artifacts [all|failed]` and `--artifacts-output-dir` for `testingbot espresso` and `testingbot xcuitest`. A retried run is started again on the uploaded app; the last attempt decides the exit code, the `--report` and the artifacts. Artifacts (video, logs, screenshots) are zipped with a folder per run, like `maestro`.
- `--timeout <minutes>` for `testingbot maestro`, `espresso` and `xcuitest`: how long to wait for results, counted from when the tests start and shared by every `--retry` attempt. Default 60.
- `--fail-fast` for `testingbot maestro`, `espresso` and `xcuitest`: at the first failure that will not be retried, the runs still queued or running are cancelled. The command waits for them to stop, then reports as usual and fails with exit code 2.

- `--priority high|normal|low` for `testingbot maestro`, `espresso` and `xcuitest`: where the runs go in your own queue while they wait for a free parallel slot. High starts before normal, normal before low, then oldest first. It does not take slots from other accounts or raise your parallel limit. Needs the matching API change; older API versions ignore it.

### Changed

- When the wait for results times out (after `--timeout`, or the default 60 minutes), the CLI now cancels the runs that are still queued or running, prints the results so far and exits with code 2 (`outcome: failed` with an `error` in `--json`). Before, it exited with code 1 and left the runs going. `testingbot status --wait` still only stops watching and leaves the runs alone.

## 1.4.3 - 2026-10-27

### Added

- `testingbot whoami`: shows the account, plan, minutes left and concurrency, and which credentials are in use (options, `TB_KEY`/`TB_SECRET` or `~/.testingbot`).
- `testingbot logout`: deletes `~/.testingbot`, and warns when `TB_KEY`/`TB_SECRET` still apply.
- `testingbot devices`: lists device names and OS versions per framework, or real devices with their availability with `--real` (needs credentials), along with the flags the run commands take to select them.
- `--disable-animations` / `--no-disable-animations` for `testingbot maestro`, sent as `maestroOptions.disableAnimations` only when one of them is given, so `platform.ios/android.disableAnimations` in `config.yaml` (and the device default) still apply otherwise.
- `--debug` for `testingbot espresso`, which logs API responses the way it already did for `xcuitest` and `maestro`.

### Fixed

- Maestro `assertScreenshot` baselines are now uploaded when the path has no extension (`assertScreenshot: screenshots/home`, which Maestro saves as `.png`) and when it uses the `{ path }` form. Before, these runs failed with "Screenshot file not found".
- `includedPaths` globs in Maestro's `config.yaml` are now bundled, which covers baselines whose paths contain variables (`screenshots/${DEVICE}/home.png`) and can't be resolved before the run.
- `--download-artifacts failed` for Maestro now selects failed runs by the same rule as the exit code, so cancelled runs get their artifacts too.
- `testingbot espresso --report html` is now rejected before any upload. The Espresso API only serves JUnit reports, and before this the command exited 0 without writing a file.
- `testingbot login` now checks a random `state` value on the loopback callback, so another local process can't inject credentials or abort the login. An existing `~/.testingbot` is now set to mode `0600`.

## 1.4.2 - 2026-10-25

### Added

- `--secret-env KEY=VALUE` (repeatable) for `testingbot maestro`: passes a variable to the flows like `-e`, but the value is sent as `maestroOptions.secretEnv`, stored encrypted by the API and shown as `***` in the run options, the dashboard and the reports. A key given to both `-e` and `--secret-env` is rejected before any request is made. Values passed with `-e` remain visible in the run options and reports, so use `--secret-env` for credentials.

### Changed

- `--dry-run` and `--debug` never print `--secret-env` values; they appear as `***` in the printed request payload and API responses.

### Dependencies

- follow-redirects 1.16.1, handlebars 4.7.10 (dev).

## 1.4.1 - 2026-10-01

### Fixed

- A Maestro flow that passed (`status: DONE`, `success: 1`) no longer counts as failed just because `error_messages` is non-empty. Maestro's log4j sometimes writes "Unable to write to stream ... maestro.log" to stderr at shutdown, and that turned passing runs into exit code 2. Pass/fail now comes from `status` and `success`, and cancelled flows and runs still fail.

## 1.4.0 - 2026-09-05

### Added

- `--check-name <name>` names the GitHub pull request check `TestingBot / <name>`, so several runs on one commit (an iOS and an Android job) post separate checks that branch protection can require individually. Sent as `checkName` in the run metadata.

## 1.3.0 - 2026-09-04

### Added

- `--app-url <url>` for `testingbot maestro`: download the app under test from an http(s) URL instead of a local file. All formats are supported (`.apk`, `.apks`, `.ipa`, `.zip`, `.tar.gz`); the type is taken from the URL path, then the `Content-Disposition` header, then `Content-Type`. Expired signed links (401/403), such as EAS Build URLs after about an hour, are reported as such.
- `.tar.gz` as an app format, local or downloaded, for Expo / EAS iOS simulator builds. The archive is extracted with the system `tar` and the `.app` bundle inside (root or `Payload/`) is uploaded.
- `testingbot upload <url>` accepts URLs as well as paths.
- Inside an EAS Build job the run is tagged with the EAS build id, profile and platform, and `EAS_BUILD_GIT_COMMIT_HASH` is used as the commit SHA unless `--commit-sha` is given.

### Changed

- Only one app source may be given per run: a file, `--app-url` or `--app-binary-id`.
- Temporary downloads and extractions are removed after the upload, including when the upload fails.

### Dependencies

- @humanfs/node 0.16.8.

## 1.2.0 - 2026-09-02

### Added

- `--json` prints one JSON document on stdout (logs move to stderr); `--json-file` and `--json-file-name` write it to disk while keeping console output. Every flow attempt is listed with `attempt`, `latest`, `passed`, device, timings and errors.
- Exit codes now distinguish test failures (2) from CLI or infrastructure errors (1) for `maestro`, `espresso` and `xcuitest`. With `--json-file` a failed run exits 0 so the file is the contract.
- `testingbot status --id <projectId> [--wait]`, `testingbot artifacts --id <projectId>`, `testingbot list` and `testingbot upload <app>` for working with runs started earlier, typically with `--async`.
- `--app-binary-id <projectId>` reuses an app uploaded earlier without re-uploading it. Every run prints its project ID after the upload.
- `--device-matrix "<device>[:<version>][:real]"` runs every flow on each listed device in one command, each device with its own run, results and retries.
- `--branch`, `--pr-url` and repeatable `-m/--metadata KEY=VALUE` run metadata; `--exclude-flows` to leave files, directories or globs out of the bundle; `--report allure`.
- Alternative spellings for common flags are accepted as hidden aliases (`--app-file`, `--flows`, `--apiKey`, `--device-model`, `--device-os`, `--format`, `--output`, `--test-suite-name`).
- The CLI logs when the server registered a GitHub status check for the run.

### Changed

- JSON output reports the device that actually ran, not a wildcard request.
- `status --wait` detaches on Ctrl-C without cancelling the runs.

### Fixed

- Maestro fails instead of uploading a bundle with no runnable flow.
- Repeatable options no longer leak values between invocations.

### Dependencies

- js-yaml, socket.io-parser and brace-expansion updates; workflow permissions for code scanning.

## 1.1.1 - 2026-07-27

### Changed

- Improved Maestro cancel signal handling.
- Maestro output distinguishes top-level flows from bundled subflows and warns when a flow runs both as top-level and as a subflow.

### Dependencies

- axios 1.18.0, js-yaml 4.3.0 and transitive updates for Dependabot alerts.
