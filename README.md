<p align="center">
  <a href="https://testingbot.com">
    <img src="resources/logo.svg" alt="Maestro Cloud Testing" width="400">
  </a>
  <br>
  <strong>Run mobile tests on real devices in the cloud</strong>
</p>

<p align="center">
  <a href="https://github.com/testingbot/testingbotctl/actions/workflows/test.yml">
    <img src="https://github.com/testingbot/testingbotctl/actions/workflows/test.yml/badge.svg" alt="Run Tests">
  </a>
  <a href="https://www.npmjs.com/package/@testingbot/cli">
    <img src="https://img.shields.io/npm/v/@testingbot/cli.svg" alt="npm version">
  </a>
  <a href="https://www.npmjs.com/package/@testingbot/cli">
    <img src="https://img.shields.io/npm/dm/@testingbot/cli.svg" alt="npm downloads">
  </a>
  <a href="https://github.com/testingbot/testingbotctl/blob/main/LICENSE">
    <img src="https://img.shields.io/npm/l/@testingbot/cli.svg" alt="license">
  </a>
</p>

<p align="center">
  <a href="https://testingbot.com">Website</a>
  ·
  <a href="https://testingbot.com/support/app-automate/maestro">Documentation</a>
  ·
  <a href="https://www.npmjs.com/package/@testingbot/cli">npm</a>
</p>

---

<p align="center">
  <img src="demo/demo.gif" alt="TestingBot CLI Demo" width="700">
</p>

---

Run **Espresso**, **XCUITest** and **Maestro** tests on real devices in the cloud.

- **Real Devices** — Test on thousands of real iOS and Android devices
- **Emulators & Simulators** — Fast feedback with virtual devices
- **Parallel Execution** — Split tests across multiple devices with sharding
- **CI/CD Ready** — Integrates with GitHub Actions, Jenkins, and more
- **Live Results** — Watch tests run in real-time
- **Artifacts** — Download videos, screenshots, and logs

<p align="center">
  <a href="#installation"><strong>Get Started →</strong></a>
</p>

---

## Installation

```sh
npm install -g @testingbot/cli
```

**Requirements:** NodeJS 20 or higher

Update later with `testingbot upgrade`: it runs the update for however the CLI was installed (npm, pnpm, yarn or bun). For a project dependency it prints the command instead of changing your `package.json`; `--dry-run` only shows the command.

## Authentication

The CLI requires TestingBot API credentials. You can authenticate in several ways:

### Browser Login (Recommended)

```sh
testingbot login
```

This opens your browser for authentication. After logging in, your credentials are saved to `~/.testingbot`.

### Other Methods

- **Command-line options**: `--api-key` and `--api-secret`
- **Environment variables**: `TB_KEY` and `TB_SECRET`, or `TESTINGBOT_KEY` and `TESTINGBOT_SECRET` (`TB_*` wins when both pairs are set)
- **Config file**: Create `~/.testingbot` with content `key:secret`

Command-line options win over the environment variables, which win over the file.

### Check or remove credentials

```sh
testingbot whoami          # account, plan, minutes left, concurrency, and which credentials are used
testingbot whoami --json
testingbot logout          # deletes ~/.testingbot (environment variables are not touched)
```

### List devices

`testingbot devices` lists the device names and OS versions each framework can run on, in the form `--device`, `--deviceVersion` / `--platform-version` and `--device-matrix` accept. No credentials are needed, except with `--real`.

```sh
testingbot devices                              # Maestro emulators and simulators
testingbot devices --framework xcuitest         # or espresso
testingbot devices --platform ios --real        # real devices, with live availability
testingbot devices --json
```

### Failed tests of a Selenium / Appium build

Selenium and Appium sessions are started by your own test runner, so TestingBot cannot start them again. `testingbot failed-tests` prints the name of each failed test in a build (the `build` capability, or the numeric build ID), one per line, for your CI to pass to its runner's own filter. Tests without a `name` are listed on stderr by session ID.

```sh
testingbot failed-tests "nightly-$CI_PIPELINE_ID"          # one test name per line
testingbot failed-tests 123456 --json                      # id, name, sessionId, browser, os, statusMessage
```

## Project setup

### `testingbot init` and `.testingbot.yml`

`testingbot init` looks at your project (Maestro flows, APKs, IPAs, Xcode projects) and writes `.testingbot.yml` with the app, the flows or test app, and a device. After that, a plain `testingbot maestro` (or `espresso` / `xcuitest`) runs with those defaults:

```sh
testingbot init                 # detect and write .testingbot.yml
testingbot init --ci github     # also write .github/workflows/testingbot.yml
testingbot init --ci gitlab     # also write .gitlab/testingbot.yml, to include from .gitlab-ci.yml
testingbot init --ci jenkins    # also write Jenkinsfile.testingbot, the Script Path for a Pipeline job
testingbot maestro              # runs with the defaults
testingbot maestro --device "Galaxy S24" smoke/   # the command line always wins
```

```yaml
# .testingbot.yml
maestro:
  app: app/build/outputs/apk/debug/app-debug.apk
  flows:
    - .maestro
  device: Pixel 9
  deviceVersion: "15"
  retry: 1
```

Keys are option names, in camelCase or as the flag (`device-version`). Relative paths are relative to the file, which is found in the current directory or any parent, so it works from subdirectories. An app or flows given on the command line replace the configured ones. Credentials are refused: the file is meant to be committed. `TESTINGBOT_CONFIG=path/to/file.yml` uses another file, `TESTINGBOT_CONFIG=none` none at all.

### Shell completion

Tab-completes commands, options, fixed values and **device names and OS versions** (from the catalog cached by your last run or `testingbot devices`):

```sh
echo 'eval "$(testingbot completion zsh)"' >> ~/.zshrc     # or bash: ~/.bashrc
testingbot completion fish > ~/.config/fish/completions/testingbot.fish
```

### `testingbot doctor`

Checks your setup and says what to fix: CLI and Node.js versions, credentials, account and minutes left, whether `api.testingbot.com` is reachable (and through which proxy), `.testingbot.yml`, and shell completion. `testingbot doctor --json` is handy for support tickets.

## Commands

### Maestro

Run Maestro UI tests on real devices and emulators/simulators.

```sh
testingbot maestro <app> <flows...> [options]
```

**Arguments:**

- `app` - Path to your app file (.apk, .ipa, .app, .zip, or an EAS iOS simulator .tar.gz)
- `flows` - One or more paths to flow files (.yaml/.yml), directories, .zip files, or glob patterns

**App Options:**

| Option                        | Description                                                                                                                                                                                                                                                                                |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--app <path>`                | Path to the application under test (alternative to the positional `app` argument)                                                                                                                                                                                                          |
| `--other-app <path-or-url>`   | Additional companion app to install on the device alongside `--app`. Accepts a local file path (`.apk`, `.ipa`, `.app`, `.zip`) **or** a `tb://<appkey>` / `http(s)://...` URL — local paths are uploaded; URLs are passed through to the run as-is. Repeatable, **max 4** entries.        |
| `--app-url <url>`             | Download the app from an http(s) URL instead of a local file: `.apk`, `.ipa`, `.zip` or an EAS Build iOS `.tar.gz` (the `.app` inside is extracted automatically). Every positional argument is then a flow. Signed URLs such as EAS links expire after about an hour, so pass a fresh one |
| `--app-binary-id <projectId>` | Reuse the app of a project uploaded earlier (`testingbot upload`, or any previous run's Project ID) instead of uploading one. Every positional argument is then a flow. The platform is taken from the stored app unless `--platform` is given                                             |

**Device Options:**

| Option                        | Description                                                                                                                                                                                                                               |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--device <name>`             | Device name (e.g., "Pixel 9", "iPhone 16")                                                                                                                                                                                                |
| `--platform <name>`           | Platform: Android or iOS                                                                                                                                                                                                                  |
| `--deviceVersion <version>`   | OS version (e.g., "14", "17.2")                                                                                                                                                                                                           |
| `--real-device`               | Use a real device instead of emulator/simulator                                                                                                                                                                                           |
| `--device-matrix <cells>`     | Run every flow on each listed device in one go. Cells are `<device>[:<version>][:real]`, comma-separated or repeatable. Cannot be combined with `--device` or `--deviceVersion`; `--real-device` (or an `.ipa` app) applies to every cell |
| `--orientation <orientation>` | Screen orientation: PORTRAIT or LANDSCAPE                                                                                                                                                                                                 |
| `--disable-animations`        | Turn off device animations (Android animation scales, iOS Reduce Motion). `--no-disable-animations` keeps them on. Overrides `platform.*.disableAnimations` in config.yaml                                                                |
| `--device-locale <locale>`    | Device locale, e.g. "de_DE"; "de", "de-DE" or "deu" work too                                                                                                                                                                              |
| `--timezone <timezone>`       | Timezone (e.g., "America/New_York", "Europe/London")                                                                                                                                                                                      |

**Test Configuration:**

| Option                        | Description                                                                                                                                                                                                      |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--name <name>`               | Test name for dashboard identification                                                                                                                                                                           |
| `--groups <names>`            | Tag the test session with one or more groups (comma-separated). Groups appear on the test in the TestingBot dashboard                                                                                            |
| `--include-tags <tags>`       | Only run flows with these tags (comma-separated)                                                                                                                                                                 |
| `--exclude-tags <tags>`       | Exclude flows with these tags (comma-separated)                                                                                                                                                                  |
| `--exclude-flows <paths>`     | Flow files, directories or glob patterns to leave out of the run (comma-separated, repeatable). An excluded flow that another flow still invokes via `runFlow` is bundled as a subflow but never runs on its own |
| `-e, --env <KEY=VALUE>`       | Environment variable for flows (can be repeated). The value is stored in plain text and shown in the run options, in the dashboard and in reports                                                                |
| `--secret-env <KEY=VALUE>`    | Like `--env`, but the value is stored encrypted and shown as `***` in the run options, in the dashboard and in reports (can be repeated). A key may not be given to both flags                                   |
| `--env-file <path>`           | Read `--env` variables from a `.env` file (can be repeated; a later file wins). `-e` wins over the file                                                                                                          |
| `--secret-env-file <path>`    | Read `--secret-env` variables from a `.env` file (can be repeated). `--secret-env` wins over the file                                                                                                            |
| `--config <path>`             | Path to a custom Maestro config file (default: config.yaml in project root)                                                                                                                                      |
| `--maestro-version <version>` | Maestro version to use (e.g., "2.0.10")                                                                                                                                                                          |

Values passed with `-e` are stored in plain text: they are returned in the run's `options.env` by the API, shown in the dashboard and embedded in the JUnit and HTML reports. Values passed with `--secret-env` are stored encrypted and never returned; the API, the dashboard and the reports show `***` in their place. Use `--secret-env` for passwords, tokens and API keys. The CLI itself never prints the values of either, not even with `--debug` or `--dry-run`: it shows the names with `***`.

**Network & Location:**

| Option                       | Description                                                 |
| ---------------------------- | ----------------------------------------------------------- |
| `--throttle-network <speed>` | Network throttling: 4G, 3G, Edge, airplane, or disable      |
| `--geo-country-code <code>`  | Geographic IP location (ISO country code, e.g., "US", "DE") |

**Tunnel:**

| Option                     | Description                                                                     |
| -------------------------- | ------------------------------------------------------------------------------- |
| `-t, --tunnel`             | Start a TestingBot tunnel for this test run (cannot be combined with `--async`) |
| `--tunnel-identifier <id>` | Identifier for the tunnel, allowing multiple tunnels in parallel                |
| `--no-tunnel`              | Keep this run off every tunnel, even one already running on your account        |

**Output Options:**

| Option                          | Description                                                                                                                                                                              |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--async`                       | Start tests and exit without waiting for results                                                                                                                                         |
| `-q, --quiet`                   | Suppress progress output                                                                                                                                                                 |
| `--json`                        | Print results as a single JSON document on stdout (logs move to stderr). Implies `--quiet`. Exit code 2 when tests fail                                                                  |
| `--json-file`                   | Write results as JSON to a file (default: `<appId>_testingbot.json` in the current directory). Implies `--quiet`. Exit code stays 0 when tests fail so the pipeline can gate on the file |
| `--json-file-name <path>`       | Custom path for the JSON results file (requires `--json-file`)                                                                                                                           |
| `--report <format>`             | Download report after completion: `html`, `html-detailed`, `junit` or `allure`                                                                                                           |
| `--report-output-dir <path>`    | Directory to save reports (required with --report)                                                                                                                                       |
| `--download-artifacts [mode]`   | Download test artifacts (logs, screenshots, video). Mode: `all` (default) or `failed`                                                                                                    |
| `--artifacts-output-dir <path>` | Directory to save artifacts zip (defaults to current directory)                                                                                                                          |
| `--maestro-output`              | With `--download-artifacts`: also unpack each flow's Maestro output (`commands.json`, `screen-hierarchy/*.json`, step screenshots) into `maestro-output/`                                |

**Advanced Options:**

| Option                    | Description                                                                                                                                                                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--shard-split <number>`  | Split flows into N parallel sessions for faster execution                                                                                                                                                                                                                |
| `--retry <count>`         | Retry failed flows up to N times (0-2, default 0). Re-runs only the flows (or shards) that failed, the moment they fail, while the rest of the run continues. Cannot be combined with `--async`.                                                                         |
| `--timeout <minutes>`     | Stop waiting for results after N minutes (default 60), counted from when the tests start and including `--retry` attempts. Unfinished runs are stopped and the command fails with exit code 2. Cannot be combined with `--async`.                                        |
| `--fail-fast`             | Stop at the first failure that will not be retried: the runs still queued or running are cancelled, and the summary, reports and artifacts cover what ran. With `--retry`, a test only counts as failed once its retries are used up. Cannot be combined with `--async`. |
| `--max-failures <number>` | Let TestingBot stop each run once this many flows (shards, when sharded) have failed; the flows that have not finished are not run and the run fails. Enforced server-side, so it also works with `--async`. Counted per run (per device).                               |
| `--priority <level>`      | Queue priority among your own runs waiting for a free parallel slot: `high`, `normal` (default) or `low`. Higher priority starts first, then the oldest run. It does not take slots from other accounts or raise your parallel limit.                                    |
| `--ignore-checksum-check` | Skip checksum verification and always upload the app                                                                                                                                                                                                                     |

> **Note on `--retry`:** a failed flow/shard is retried immediately — as soon as it fails — without waiting for the other flows in the run to finish. Retry attempts appear live in the flow table marked with a `↻` icon. Each flow is retried independently up to N times, stopping as soon as that flow passes. Pass/fail uses the result of the **last** attempt per flow (last-attempt-wins), consistently across the CLI exit code, the TestingBot dashboard, and reports downloaded via `--report`.

**CI/CD Integration:**

| Option                       | Description                                                                                                                                                                |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--branch <name>`            | Git branch this test run was built from                                                                                                                                    |
| `--commit-sha <sha>`         | Git commit SHA associated with this test run                                                                                                                               |
| `--pull-request-id <id>`     | Pull request ID this test run originated from                                                                                                                              |
| `--pr-url <url>`             | Pull request URL this test run originated from                                                                                                                             |
| `--repo-name <name>`         | Repository name (e.g., GitHub repo slug)                                                                                                                                   |
| `--repo-owner <owner>`       | Repository owner (e.g., GitHub organization or username)                                                                                                                   |
| `-m, --metadata <KEY=VALUE>` | Free-form metadata attached to the run and shown in the dashboard (repeatable, e.g. `-m team=mobile -m env=staging`)                                                       |
| `--check-name <name>`        | Name the GitHub pull request check `TestingBot / <name>` so several runs on one commit (iOS, Android) post separate checks that branch protection can require individually |
| `--cancel-previous`          | Before starting, cancel your queued or running runs of the same repository and branch (or pull request) from an earlier commit. Runs on the same commit are left alone     |

**Allure reports:** `--report allure` converts each run's results into Allure result files under `<report-output-dir>/allure-results/`, one JSON per flow with its steps, status and failure details. Render them with `allure serve <report-output-dir>/allure-results` (requires the [Allure CLI](https://allurereport.org/docs/install/)). Results from several runs or shards accumulate in the same directory.

**Migrating from Maestro Cloud:** the `maestro cloud` spelling of common flags is accepted as hidden aliases, so an existing command line runs unchanged: `--app-file`, `--flows <a,b>`, `--apiKey`, `--device-model iPhone-17-Pro`, `--device-os iOS-18-2` / `android-34`, `--format JUNIT|HTML`, `--output <file>` (its directory becomes `--report-output-dir`) and `--test-suite-name`. The canonical flag wins when both are given.

**Examples:**

```sh
# Basic usage
testingbot maestro app.apk ./flows

# Multiple flow directories
testingbot maestro app.apk ./flows/smoke ./flows/regression ./flows/e2e

# With device selection
testingbot maestro app.apk ./flows --device "Pixel 8" --deviceVersion "14"

# Android app on real device with tags
testingbot maestro app.apk ./flows --device "Samsung Galaxy S24" --real-device --include-tags "smoke,regression"

# Tag the test session with groups (visible in the dashboard)
testingbot maestro app.apk ./flows --groups "smoke,critical"

# With environment variables: -e for plain values, --secret-env for credentials
testingbot maestro app.apk ./flows -e API_URL=https://staging.example.com --secret-env API_KEY=s3cretValue123

# With companion apps installed alongside the main app (up to 4)
# Each --other-app can be a local file (uploaded) or a tb:// / http(s):// URL (passed through)
testingbot maestro --app main.apk \
  --other-app helper.apk \
  --other-app tb://existing-appkey \
  --other-app https://example.com/mock-server.apk \
  ./flows

# Download JUnit report
testingbot maestro app.apk ./flows --report junit --report-output-dir ./reports

# Download all artifacts (logs, screenshots, video)
testingbot maestro app.apk ./flows --download-artifacts --name "build-123"

# Download artifacts only for failed tests
testingbot maestro app.apk ./flows --download-artifacts failed --artifacts-output-dir ./artifacts

# Use a custom config file
testingbot maestro app.apk ./flows --config .maestro/ci-config.yaml

# Run in background (async)
testingbot maestro app.apk ./flows --async

# Split flows across 3 shards, grouping all flows over 3 parallel sessions
testingbot maestro app.apk ./flows --shard-split 3

# Retry failed flows up to 2 times (re-runs only the flows that failed)
testingbot maestro app.apk ./flows --retry 2

# CI/CD integration with Git metadata
testingbot maestro app.apk ./flows \
  --commit-sha "abc123def" \
  --pull-request-id "42" \
  --repo-owner "myorg" \
  --repo-name "myapp"
```

#### Device matrix

Run the same flows across several devices in a single command. Each cell names exactly one device; there is no cross-product, because not every device exists in every OS version. Every flow runs once per device, so the cost is devices × flows, and the CLI prints that summary before submitting.

```sh
testingbot maestro app.apk ./flows \
  --device-matrix "Pixel 9:14" \
  --device-matrix "Samsung Galaxy S24:14:real" \
  --device-matrix "Pixel 8"
```

Each device becomes its own run with its own results, live table rows and dashboard link; `--json` lists the `device` per run, and `--retry` re-runs only the flow that failed on the device it failed on. If any cell is not a valid device/OS combination the whole request is rejected and nothing runs, so a matrix never partially submits.

#### Organizing flows and subflows

Every top-level flow you pass runs as its own test. A **subflow** (a reusable
flow another flow pulls in with `runFlow`) should **not** be passed as a
top-level flow — if it is, it runs twice: once standalone and once as part of
the flow that calls it.

> Maestro has no notion of a "subflow-only" file. A `.yaml` sitting alongside
> your real flows is a runnable flow, regardless of its name. Naming it
> `*.shared.yaml` does **not** make Maestro treat it as shared.

Recommended structure — keep subflows in their own directory:

```
flows/
  login.yaml            # top-level, runs
  checkout.yaml         # top-level, runs
  subflows/
    sign-in.yaml        # only runs when a flow calls it via runFlow
```

```yaml
# flows/login.yaml
- runFlow:
    file: subflows/sign-in.yaml
    env:
      APP_ID: com.example.app
```

Then pass only the directory of top-level flows:

```sh
# Runs login.yaml and checkout.yaml; sign-in.yaml is bundled automatically
# (as a runFlow dependency) but never runs on its own.
testingbot maestro app.apk ./flows
```

When you pass individual files, list only the flows you want to run — their
`runFlow` targets are discovered and uploaded for you:

```sh
# Correct: only the top-level flow. sign-in.yaml is bundled automatically.
testingbot maestro app.apk ./flows/login.yaml

# Wrong: sign-in.yaml would run twice.
testingbot maestro app.apk ./flows/login.yaml ./flows/subflows/sign-in.yaml
```

Other ways to keep a subflow out of a run:

- **`config.yaml` globs** — list only the folders that hold top-level flows
  (e.g. `flows: ["*.yaml"]`), leaving subflow folders out of discovery.
- **Tags** — add `tags: [subflow]` to the subflow's header and pass
  `--exclude-tags subflow`.

**Preview before you run.** `--dry-run` prints exactly which flows run
standalone and which are bundled as `runFlow` subflows, without spending any
device minutes:

```sh
testingbot maestro app.apk ./flows --dry-run
```

`testingbotctl` also prints a warning if a flow you passed will run more than
once because another top-level flow calls it via `runFlow`.

### Files the flows use

Files referenced by `runFlow`, `runScript`, `addMedia` and `assertScreenshot` are bundled automatically, relative to the flow that references them. For `assertScreenshot`, `.png` is added when the path has no extension, as Maestro does.

A path that contains a variable, such as `screenshots/${DEVICE}/home.png`, can't be resolved before the run. List the files under `includedPaths` in `config.yaml`. The globs are relative to the config file and must stay inside the flows directory:

```yaml
# config.yaml
flows:
  - 'flows/*'
includedPaths:
  - 'screenshots/**'
```

`--dry-run` lists every bundled file and warns about references that won't be in the upload.

---

### Upload once, run many times

`testingbot upload` pushes an app once and prints a Project ID. Later runs pass that ID with `--app-binary-id` and skip the upload entirely; each run still gets its own project and results.

```sh
testingbot upload app.apk
#   Uploaded app.apk. Project ID: 4321
#   Run flows against it with: testingbot maestro --app-binary-id 4321 ./flows

APP_ID=$(testingbot upload app.apk --json | jq -r .appId)
testingbot maestro --app-binary-id "$APP_ID" ./flows/smoke
testingbot maestro --app-binary-id "$APP_ID" ./flows/regression --device "Pixel 9"
```

Every `maestro` run also prints its Project ID after the app upload, so any previous run's ID works with `--app-binary-id` too. Unchanged binaries are deduplicated by checksum on upload as well; pass `--ignore-checksum-check` to force a fresh upload.

**`upload <appFile>`**

| Option                    | Description                                          |
| ------------------------- | ---------------------------------------------------- |
| `--ignore-checksum-check` | Skip checksum verification and always upload the app |
| `-q, --quiet`             | Suppress upload progress                             |

`--json` returns `{ provider, appId, file, url }`. Fails with exit code `1` if the upload was rejected.

### Expo / EAS Build

`eas build` produces a download URL rather than a local file, and for iOS simulator builds the artifact is a `.tar.gz` containing the `.app`. Both are handled directly:

```sh
# iOS simulator build from EAS (tar.gz with the .app inside)
URL=$(eas build --platform ios --profile preview --json --non-interactive | jq -r '.[0].artifacts.buildUrl')
testingbot maestro --app-url "$URL" ./flows --device "iPhone 16"

# Android build from EAS
URL=$(eas build --platform android --profile preview --json --non-interactive | jq -r '.[0].artifacts.buildUrl')
testingbot maestro --app-url "$URL" ./flows --device "Pixel 9"

# A local tar.gz works too
testingbot maestro build.tar.gz ./flows
```

Inside an EAS Build or EAS Workflows job, the run is tagged automatically with the EAS build id, profile and platform, and `EAS_BUILD_GIT_COMMIT_HASH` is used as the commit SHA unless `--commit-sha` is given. `testingbot upload <url>` accepts URLs as well.

### Status, artifacts and list

Commands for working with Maestro projects after they were started, typically together with `--async`. Every command accepts `--api-key` / `--api-secret`, `--debug`, and the `--json`, `--json-file`, `--json-file-name` output flags described under [JSON Output](#json-output).

```sh
# Start tests without waiting and capture the project id
testingbot maestro app.apk ./flows --async --json | jq -r .appId

# Check on it later; --wait blocks with live progress and exits 2 on failure
testingbot status --id 1234
testingbot status --id 1234 --wait

# Re-run only what failed, on the same devices, without uploading again
testingbot rerun --id 1234
testingbot rerun --id 1234 --run 5678 --flow login.yaml

# Fetch reports and artifacts once it finished
testingbot artifacts --id 1234 --report junit --report-output-dir ./reports
testingbot artifacts --id 1234 --download-artifacts failed --artifacts-output-dir ./artifacts
testingbot artifacts --id 1234 --download-artifacts --flow login.yaml
testingbot artifacts --id 1234 --download-artifacts failed --maestro-output

# Browse recent projects
testingbot list
testingbot list --count 25 --offset 25 --json
```

**`status --id <projectId>`**

| Option        | Description                                                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `-w, --wait`  | Block until every run has finished, showing the same live flow table as a foreground run. Ctrl-C detaches without cancelling the runs |
| `-q, --quiet` | Suppress progress output                                                                                                              |

Exit code is `0` while the project is still running (JSON `outcome: "running"`), `0`/`2` once it completed, `1` on errors.

**`rerun --id <projectId>`**

Re-runs flows of an earlier project on the same devices, with the same options. Nothing is uploaded again, and flows that passed are not re-run. Each flow runs again as a new attempt inside its original run (shown with `↻` in the flow table), so the dashboard and reports show the latest result.

| Option                          | Description                                                                                        |
| ------------------------------- | -------------------------------------------------------------------------------------------------- |
| `--run <runIds>`                | Only re-run flows of these runs (devices), comma-separated or repeatable. See `status` for run IDs |
| `--flow <names>`                | Re-run these flows by name (`login` or `login.yaml`) or flow ID, even if they passed               |
| `--async`                       | Queue the re-run and exit without waiting                                                          |
| `--report <format>`             | Download report for the re-run runs: `html`, `html-detailed`, `junit` or `allure`                  |
| `--report-output-dir <path>`    | Directory to save reports (required with `--report`)                                               |
| `--download-artifacts [mode]`   | Download logs, screenshots and video. Mode: `all` (default) or `failed`                            |
| `--artifacts-output-dir <path>` | Directory to save the artifacts zip (defaults to current directory)                                |
| `-q, --quiet`                   | Suppress progress output                                                                           |

Without `--flow`, every failed flow is re-run. The live table, exit code (`0` passed, `2` failed, `1` error) and downloads cover only the runs that were re-run. Ctrl-C detaches without cancelling. Flows of a cancelled run cannot be re-run one by one; retry the whole run from the dashboard instead.

**`artifacts --id <projectId>`**

| Option                          | Description                                                                                                                  |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `--report <format>`             | Download report: `html`, `html-detailed`, `junit` or `allure`                                                                |
| `--report-output-dir <path>`    | Directory to save reports (required with `--report`)                                                                         |
| `--download-artifacts [mode]`   | Download logs, screenshots and video. Mode: `all` (default) or `failed` (only the flows that failed)                         |
| `--artifacts-output-dir <path>` | Directory to save the artifacts zip (defaults to current directory)                                                          |
| `--run <runIds>`                | Only these runs (devices), comma-separated or repeatable. See `status` for run IDs                                           |
| `--flow <names>`                | Only the artifacts of these flows, by name (`login` or `login.yaml`) or flow ID, comma-separated or repeatable               |
| `--maestro-output`              | Also unpack each flow's Maestro output (`commands.json`, `screen-hierarchy/*.json`, step screenshots) into `maestro-output/` |

`--flow` downloads every attempt of the named flows (a retried flow keeps its failing attempt) and leaves out the run-wide video, logs and combined report, so you get only those flows' files instead of the whole project. Fails with exit code `1` if the project is still running; use `status --wait` first.

**`list`**

| Option              | Description                                       |
| ------------------- | ------------------------------------------------- |
| `--count <number>`  | Maximum number of projects to return (default 10) |
| `--offset <number>` | Number of projects to skip, for pagination        |

Projects are listed newest first with id, name, state, run and flow counts. `--json` returns `{ provider, meta: { offset, count, total }, projects: [...] }` with a dashboard `url` per project.

### Espresso

Run Android Espresso tests on real devices and emulators.

```sh
testingbot espresso [appFile] [testAppFile] [options]
```

**Arguments:**

- `appFile` - Path to application APK file
- `testAppFile` - Path to test APK file containing Espresso tests

**Device Options:**

| Option                         | Description                                          |
| ------------------------------ | ---------------------------------------------------- |
| `--app <path>`                 | Path to application APK file                         |
| `--test-app <path>`            | Path to test APK file                                |
| `--device <name>`              | Device name (e.g., "Pixel 6", "Samsung.\*")          |
| `--platform-version <version>` | Android OS version (e.g., "12", "13", "14")          |
| `--real-device`                | Use a real device instead of an emulator             |
| `--tablet-only`                | Only allocate tablet devices                         |
| `--phone-only`                 | Only allocate phone devices                          |
| `--locale <locale>`            | Device locale, e.g. "de_DE"; "de", "de-DE" or "deu" work too |
| `--timezone <timezone>`        | Timezone (e.g., "America/New_York", "Europe/London") |

**Test Configuration:**

| Option                   | Description                                           |
| ------------------------ | ----------------------------------------------------- |
| `--name <name>`          | Test name for dashboard identification                |
| `--build <build>`        | Build identifier for grouping test runs               |
| `--test-runner <runner>` | Custom test instrumentation runner                    |
| `--language <lang>`      | App language (ISO 639-1 code, e.g., "en", "fr", "de") |

**Test Filtering:**

| Option                           | Description                                                           |
| -------------------------------- | --------------------------------------------------------------------- |
| `--class <classes>`              | Run tests in specific classes (comma-separated fully qualified names) |
| `--not-class <classes>`          | Exclude tests in specific classes                                     |
| `--package <packages>`           | Run tests in specific packages (comma-separated)                      |
| `--not-package <packages>`       | Exclude tests in specific packages                                    |
| `--annotation <annotations>`     | Run tests with specific annotations (comma-separated)                 |
| `--not-annotation <annotations>` | Exclude tests with specific annotations                               |
| `--size <sizes>`                 | Run tests by size: small, medium, large (comma-separated)             |

**Network & Location:**

| Option                       | Description                                                 |
| ---------------------------- | ----------------------------------------------------------- |
| `--throttle-network <speed>` | Network throttling: 4G, 3G, Edge, or airplane               |
| `--geo-location <code>`      | Geographic IP location (ISO country code, e.g., "US", "DE") |

**Tunnel:**

| Option                     | Description                                                                     |
| -------------------------- | ------------------------------------------------------------------------------- |
| `-t, --tunnel`             | Start a TestingBot tunnel for this test run (cannot be combined with `--async`) |
| `--tunnel-identifier <id>` | Identifier for the tunnel, allowing multiple tunnels in parallel                |
| `--no-tunnel`              | Keep this run off every tunnel, even one already running on your account        |

**Output Options:**

| Option                          | Description                                                                                                                                                                                                                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--async`                       | Start tests and exit without waiting for results                                                                                                                                                                                                                         |
| `-q, --quiet`                   | Suppress progress output                                                                                                                                                                                                                                                 |
| `--json`                        | Print results as a single JSON document on stdout (logs move to stderr). Implies `--quiet`. Exit code 2 when tests fail                                                                                                                                                  |
| `--json-file`                   | Write results as JSON to a file (default: `<appId>_testingbot.json` in the current directory). Implies `--quiet`. Exit code stays 0 when tests fail so the pipeline can gate on the file                                                                                 |
| `--json-file-name <path>`       | Custom path for the JSON results file (requires `--json-file`)                                                                                                                                                                                                           |
| `--report <format>`             | Download report after completion: junit (Espresso has no HTML report)                                                                                                                                                                                                    |
| `--report-output-dir <path>`    | Directory to save reports (required with --report)                                                                                                                                                                                                                       |
| `--retry <count>`               | Run a failed test again up to N times (0-2). The last attempt decides the result, the report and the artifacts                                                                                                                                                           |
| `--timeout <minutes>`           | Stop waiting for results after N minutes (default 60), counted from when the tests start and including `--retry` attempts. Unfinished runs are stopped and the command fails with exit code 2. Cannot be combined with `--async`.                                        |
| `--fail-fast`                   | Stop at the first failure that will not be retried: the runs still queued or running are cancelled, and the summary, reports and artifacts cover what ran. With `--retry`, a test only counts as failed once its retries are used up. Cannot be combined with `--async`. |
| `--priority <level>`            | Queue priority among your own runs waiting for a free parallel slot: `high`, `normal` (default) or `low`. Higher priority starts first, then the oldest run. It does not take slots from other accounts or raise your parallel limit.                                    |
| `--download-artifacts [mode]`   | Download video, logs and screenshots as a zip after completion: `all` (default) or `failed`                                                                                                                                                                              |
| `--artifacts-output-dir <path>` | Directory for the artifacts zip (defaults to the current directory)                                                                                                                                                                                                      |

**Examples:**

```sh
# Basic usage with positional arguments
testingbot espresso app.apk app-test.apk --device "Pixel 8"

# Using named options
testingbot espresso --app app.apk --test-app app-test.apk --device "Pixel 8"

# Real device with specific Android version
testingbot espresso app.apk app-test.apk \
  --device "Samsung Galaxy S24" \
  --platform-version "14" \
  --real-device

# Run specific test classes
testingbot espresso app.apk app-test.apk \
  --device "Pixel 8" \
  --class "com.example.LoginTest,com.example.HomeTest"

# Run tests with annotations
testingbot espresso app.apk app-test.apk \
  --device "Pixel 8" \
  --annotation "com.example.SmokeTest" \
  --size "small,medium"

# With network throttling and geolocation
testingbot espresso app.apk app-test.apk \
  --device "Pixel 8" \
  --throttle-network "3G" \
  --geo-location "DE" \
  --language "de"

# Download JUnit report
testingbot espresso app.apk app-test.apk \
  --device "Pixel 8" \
  --report junit \
  --report-output-dir ./reports
```

---

### XCUITest

Run iOS XCUITest tests on real devices and simulators.

```sh
testingbot xcuitest [appFile] [testAppFile] [options]
```

**Arguments:**

- `appFile` - Path to application IPA file
- `testAppFile` - Path to test ZIP file containing XCUITests

**Device Options:**

| Option                         | Description                                          |
| ------------------------------ | ---------------------------------------------------- |
| `--app <path>`                 | Path to application IPA file                         |
| `--test-app <path>`            | Path to test ZIP file                                |
| `--device <name>`              | Device name (e.g., "iPhone 15", "iPad.\*")           |
| `--platform-version <version>` | iOS version (e.g., "17.0", "18.2")                   |
| `--real-device`                | Use a real device instead of a simulator             |
| `--tablet-only`                | Only allocate tablet devices                         |
| `--phone-only`                 | Only allocate phone devices                          |
| `--orientation <orientation>`  | Screen orientation: PORTRAIT or LANDSCAPE            |
| `--locale <locale>`            | Device region, e.g. "DE"; "de_DE" also sets `--language de` |
| `--timezone <timezone>`        | Timezone (e.g., "America/New_York", "Europe/London") |

**Test Configuration:**

| Option              | Description                                           |
| ------------------- | ----------------------------------------------------- |
| `--name <name>`     | Test name for dashboard identification                |
| `--build <build>`   | Build identifier for grouping test runs               |
| `--language <lang>` | App language (ISO 639-1 code, e.g., "en", "fr", "de") |

**Test Selection & Environment:**

| Option | Description |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `--only-testing <tests>` | Run only these tests: `TestClass` or `TestClass/testMethod` (comma-separated, repeatable) |
| `--skip-testing <tests>` | Skip these tests: `TestClass` or `TestClass/testMethod` (comma-separated, repeatable) |
| `--test-env <KEY=VALUE>` | Environment variable for the test runner process (repeatable) |
| `--test-arg <arg>` | Launch argument for the test runner process (repeatable). Use `--test-arg=-flag` for a value that starts with `-` |
| `--app-env <KEY=VALUE>` | Environment variable for the app under test, when a test launches it (repeatable) |
| `--app-arg <arg>` | Launch argument for the app under test (repeatable). Use `--app-arg=-flag` for a value that starts with `-` |

**Network & Location:**

| Option                       | Description                                                 |
| ---------------------------- | ----------------------------------------------------------- |
| `--throttle-network <speed>` | Network throttling: 4G, 3G, Edge, or airplane               |
| `--geo-location <code>`      | Geographic IP location (ISO country code, e.g., "US", "DE") |

**Tunnel:**

| Option                     | Description                                                                     |
| -------------------------- | ------------------------------------------------------------------------------- |
| `-t, --tunnel`             | Start a TestingBot tunnel for this test run (cannot be combined with `--async`) |
| `--tunnel-identifier <id>` | Identifier for the tunnel, allowing multiple tunnels in parallel                |
| `--no-tunnel`              | Keep this run off every tunnel, even one already running on your account        |

**Output Options:**

| Option                          | Description                                                                                                                                                                                                                                                              |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--async`                       | Start tests and exit without waiting for results                                                                                                                                                                                                                         |
| `-q, --quiet`                   | Suppress progress output                                                                                                                                                                                                                                                 |
| `--json`                        | Print results as a single JSON document on stdout (logs move to stderr). Implies `--quiet`. Exit code 2 when tests fail                                                                                                                                                  |
| `--json-file`                   | Write results as JSON to a file (default: `<appId>_testingbot.json` in the current directory). Implies `--quiet`. Exit code stays 0 when tests fail so the pipeline can gate on the file                                                                                 |
| `--json-file-name <path>`       | Custom path for the JSON results file (requires `--json-file`)                                                                                                                                                                                                           |
| `--report <format>`             | Download report after completion: html or junit                                                                                                                                                                                                                          |
| `--report-output-dir <path>`    | Directory to save reports (required with --report)                                                                                                                                                                                                                       |
| `--retry <count>`               | Run a failed test again up to N times (0-2). The last attempt decides the result, the report and the artifacts                                                                                                                                                           |
| `--timeout <minutes>`           | Stop waiting for results after N minutes (default 60), counted from when the tests start and including `--retry` attempts. Unfinished runs are stopped and the command fails with exit code 2. Cannot be combined with `--async`.                                        |
| `--fail-fast`                   | Stop at the first failure that will not be retried: the runs still queued or running are cancelled, and the summary, reports and artifacts cover what ran. With `--retry`, a test only counts as failed once its retries are used up. Cannot be combined with `--async`. |
| `--priority <level>`            | Queue priority among your own runs waiting for a free parallel slot: `high`, `normal` (default) or `low`. Higher priority starts first, then the oldest run. It does not take slots from other accounts or raise your parallel limit.                                    |
| `--download-artifacts [mode]`   | Download video, logs and screenshots as a zip after completion: `all` (default) or `failed`                                                                                                                                                                              |
| `--artifacts-output-dir <path>` | Directory for the artifacts zip (defaults to the current directory)                                                                                                                                                                                                      |

**Examples:**

```sh
# Basic usage with positional arguments
testingbot xcuitest app.ipa app-test.zip --device "iPhone 16"

# Using named options
testingbot xcuitest --app app.ipa --test-app app-test.zip --device "iPhone 16"

# Real device with specific iOS version
testingbot xcuitest app.ipa app-test.zip \
  --device "iPhone 15 Pro" \
  --platform-version "17.2" \
  --real-device

# iPad in landscape mode
testingbot xcuitest app.ipa app-test.zip \
  --device "iPad Pro" \
  --tablet-only \
  --orientation LANDSCAPE

# With localization settings
testingbot xcuitest app.ipa app-test.zip \
  --device "iPhone 16" \
  --locale "DE" \
  --language "de" \
  --timezone "Europe/Berlin"

# With network throttling and geolocation
testingbot xcuitest app.ipa app-test.zip \
  --device "iPhone 16" \
  --throttle-network "3G" \
  --geo-location "DE"

# Run one test class and one test method, against a staging backend
testingbot xcuitest app.ipa app-test.zip \
  --device "iPhone 16" \
  --only-testing "LoginTests,CartTests/testCheckout" \
  --test-env API_URL=https://staging.example.com \
  --app-arg=-UITestMode

# Download HTML report
testingbot xcuitest app.ipa app-test.zip \
  --device "iPhone 16" \
  --report html \
  --report-output-dir ./reports

# Run in background
testingbot xcuitest app.ipa app-test.zip \
  --device "iPhone 16" \
  --async
```

---

## Common Features

### CI/CD Metadata

`maestro`, `espresso` and `xcuitest` all take `--branch`, `--commit-sha`, `--pull-request-id`, `--pr-url`, `--repo-owner`, `--repo-name` and `-m, --metadata <KEY=VALUE>` (repeatable). Inside GitHub Actions, GitLab CI, Bitbucket Pipelines, Azure Pipelines, CircleCI or Jenkins, the repository URL, branch, commit and pull request are read from the CI environment, so the dashboard links the run to them on whichever host the repository lives (GitHub, GitLab, Bitbucket, Azure Repos or self-hosted). Any flag overrides what was detected. Jenkins sets these variables in declarative and freestyle jobs; in a scripted pipeline, pass on what `checkout scm` returns (`GIT_URL`, `GIT_COMMIT`, `GIT_BRANCH`) with `withEnv`.

`testingbot maestro --cancel-previous` uses this context to cancel the runs of a previous push: your queued or running Maestro runs with the same repository and the same pull request (or branch) but a different commit. Runs on the same commit, such as the iOS and Android jobs of one pipeline, keep running.

### CI Job Summary and Annotations

In GitHub Actions the results are added to the job summary (`$GITHUB_STEP_SUMMARY`) as a table per device with links to TestingBot, and each failed flow or run gets an `::error` annotation, shown on the workflow run and the pull request. In Azure Pipelines the same table is attached to the build (Extensions tab) and failures are logged as errors. Annotations are left out with `--json`, since stdout then holds the JSON document. Set `TESTINGBOT_CI_SUMMARY=0` to turn this off.

### Proxy

Behind a corporate proxy, the CLI follows the standard environment variables: `HTTPS_PROXY` (and `HTTP_PROXY` for http URLs, or `ALL_PROXY`), with `NO_PROXY` for hosts to reach directly. Or pass `--proxy` to any command:

```sh
testingbot maestro app.apk ./flows --device "Pixel 8" --proxy http://user:password@proxy.example.com:3128
```

API calls, uploads, live updates and the tunnel download all go through the proxy, and `--tunnel` hands it to the tunnel (`--proxy` / `--proxy-userpwd`). HTTP and HTTPS proxies are supported; HTTPS traffic is tunnelled with CONNECT. URL-encode special characters in the password (`@` as `%40`).

### Real-time Progress

In a terminal the CLI shows a live table of flows (Maestro) or runs (Espresso, XCUITest), links to watch each run in realtime, and a summary at the end: the verdict, a row per device, flaky flows (passed on retry), the slowest flows, and the commands to re-run failures or download their videos and logs. In CI and other non-interactive output the table is printed as a plain log, one line per finished flow, without cursor movement.

While a run is live you can press:

- `o` to open the dashboard in your browser
- `d` to detach: the CLI exits and the runs keep going (pick them up with `testingbot status --id <id> --wait`)
- `Ctrl+C` to stop the runs on TestingBot (press it twice to force exit)

Use `--quiet` to suppress progress output.

Before uploading, `--device` and `--device-matrix` names are checked against the device catalog, so a typo fails right away with a suggestion ("Did you mean "Pixel 9"?"). Wildcards and regular expressions are not checked. Set `TESTINGBOT_SKIP_DEVICE_CHECK=1` to skip the check.

The app is checked too, also with `--dry-run`: an APK whose native code cannot run on the requested Android version (for example ARM-only on an Android 10 emulator; emulators with Android 11 and newer translate ARM code), an iOS simulator build on a real device, or (`maestro`) a device build on a simulator is refused before the upload. Set `TESTINGBOT_SKIP_APP_CHECK=1` to skip this check.

Maestro flows are checked for mistakes that Maestro would refuse, also with `--dry-run`: invalid YAML, misspelled commands and properties, missing required properties and invalid values. Every problem is listed with its file, line and column, including those in flows used with `runFlow`, and nothing is uploaded:

```
Found 2 problems in your flows:
  flows/login.yaml:5:3 Unknown command "tapOnn". Did you mean "tapOn"?
  flows/login.yaml:9:5 Unknown "scrollUntilVisible" property "elment". Did you mean "element"?
```

Commands the CLI does not know but that resemble no other command only give a warning, since a newer Maestro version may have them. Flows passed as a `.zip` are not checked. Set `TESTINGBOT_SKIP_FLOW_CHECK=1` to skip this check.

### Terminal features

Where the terminal supports them, links are clickable (iTerm2, WezTerm, Ghostty, kitty, Windows Terminal, VS Code, GNOME Terminal…), progress shows on the tab or taskbar (Windows Terminal, Ghostty, iTerm2), and a run that took longer than a minute ends with a desktop notification (iTerm2, Ghostty, WezTerm, kitty) or the terminal bell. None of this is written in CI or when output is piped. Settings:

| Variable | Effect |
|---|---|
| `TESTINGBOT_NOTIFY=0` | No notification or bell when a long run finishes |
| `FORCE_HYPERLINK=0` / `1` | Turn clickable links off / on |
| `TESTINGBOT_TERM_PROGRESS=0` / `1` | Turn tab/taskbar progress off / on |
| `TESTINGBOT_BANNER=full` / `compact` / `off` | The banner: full once per version, then one line |
| `NO_COLOR=1` | No colours |
| `TESTINGBOT_NO_UPDATE_CHECK=1` | Don't check npm for a newer CLI (also `NO_UPDATE_NOTIFIER`) |

### Report Downloads

All test frameworks support downloading reports after completion. Maestro and XCUITest offer JUnit and HTML; Espresso offers JUnit only:

```sh
# JUnit XML format (for CI integration)
--report junit --report-output-dir ./reports

# HTML format (for human viewing)
--report html --report-output-dir ./reports
```

### Artifact Downloads

Download all test artifacts including logs, screenshots, and video recordings (`maestro`, `espresso` and `xcuitest`):

```sh
testingbot maestro app.apk ./flows --download-artifacts --name "my-build"
testingbot xcuitest app.ipa tests.zip --download-artifacts failed
```

Artifacts are saved as a zip file named after the `--name` value (or with a timestamp if not provided), with a folder per run. `--download-artifacts failed` only fetches failed runs.

## Exit Codes

| Code | Meaning                                                                                      |
| ---- | -------------------------------------------------------------------------------------------- |
| `0`  | All tests passed (also for `--async`, `--dry-run`, and failed tests with `--json-file`)      |
| `1`  | CLI or infrastructure error: invalid arguments, missing credentials, upload failure, timeout |
| `2`  | One or more tests failed                                                                     |

Distinguishing `1` from `2` lets CI decide whether to retry the job or fail the build.

## JSON Output

`--json` prints one JSON document on stdout and moves all log lines to stderr, so `testingbot maestro app.apk ./flows --json | jq` works. `--json-file` writes the same document to disk while keeping the normal console output. Both flags imply `--quiet`.

```json
{
  "provider": "maestro",
  "outcome": "failed",
  "success": false,
  "appId": 1234,
  "url": "https://testingbot.com/members/maestro/1234",
  "runs": [
    {
      "id": 5678,
      "status": "DONE",
      "passed": false,
      "device": { "name": "Pixel 6", "platform": "Android", "version": "14" },
      "url": "https://testingbot.com/members/maestro/1234/runs/5678",
      "flows": [
        {
          "id": 1,
          "runId": 5678,
          "name": "login",
          "status": "DONE",
          "passed": true,
          "attempt": 1,
          "latest": true,
          "startedAt": "2026-01-01T00:00:00Z",
          "completedAt": "2026-01-01T00:00:30Z",
          "durationSeconds": 30,
          "errors": []
        }
      ]
    }
  ]
}
```

- `outcome` is one of `passed`, `failed`, `started` (`--async`), `dry-run`, or `error`. On `error` the document carries an `error` message and the exit code is `1`.
- `flows` (Maestro only) lists every attempt, including `--retry` re-runs. `attempt` counts from 1; `latest` marks the attempt whose verdict counts for the run.
- `runs` is empty for `--async`, `--dry-run`, and errors raised before tests were submitted.

## Documentation

For more information, visit [TestingBot Documentation](https://testingbot.com/support).

## License

MIT
