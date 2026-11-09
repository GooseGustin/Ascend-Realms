# Implementation Checklist for Service Patch

This checklist details the remaining work to finalize the service patch, focusing on configuration, bootstrap, native-host discovery, and task persistence.

## 1. Bootstrap and Configuration Path Wiring

The primary goal is to ensure the Service and CLI use a configuration directory outside the vault for cache and database files, as per ADR-0020.

- [x] **`packages/service/src/config.ts`**
    - [x] Confirm `getCacheDirectory(configDir, environment)` returns `<configDir>/.ascend` or `<configDir>/.ascend-dev`.
    - [x] Confirm `getDatabasePath(configDir, environment)` returns `<configDir>/.ascend/ascend.sqlite` or `<configDir>/.ascend-dev/ascend.sqlite`.
    - [x] Ensure both helpers are exported and have TSDoc comments.

- [x] **`packages/service/src/vault.ts`**
    - [x] Modify `bootstrapVault` to accept `cacheDirectory` and `databasePath` as arguments.
    - [x] `bootstrapVault` should no longer compute these paths itself.
    - [x] `bootstrapVault` must not create a `.ascend` directory inside the vault. Its responsibility is limited to creating user content files (`Tasks.md`, `Inbox.md`, etc.).

- [x] **`packages/service/src/server.ts`**
    - [x] In the `fetch` handler (or startup sequence), resolve `configDir`.
    - [x] Call `getCacheDirectory` and `getDatabasePath` with the resolved `configDir`.
    - [x] Pass the resulting `cacheDirectory` and `databasePath` to `bootstrapVault`.

- [x] **`packages/service/src/cli-commands.ts`**
    - [x] Locate the command responsible for bootstrapping (e.g., `start`, `background`, or a dedicated bootstrap command).
    - [x] Resolve `configDir` from the CLI flags or environment.
    - [x] Pass the resolved `cacheDirectory` and `databasePath` to `bootstrapVault` when it's called from the CLI.

## 2. Native-Host Discovery (ADR-0019 Compliance)

Verify that the native-host manifest installation is secure and correctly configured.

- [x] **`packages/service/src/native-host.ts`**
    - [x] Confirm that `installNativeHostManifest` generates a JSON manifest that includes the `allowed_extensions` key.
    - [x] The value for `allowed_extensions` must include the Chrome Extension ID for this project.

## 3. Task Parsing and Persistence (ADR-0022 Hardening)

Solidify the task parsing logic to be more robust and deterministic.

- [x] **`packages/service/src/vault.ts` (or `tasks.ts` if refactored)**
    - [x] **Zero Indentation:** Ensure top-level tasks (no preceding whitespace) are parsed correctly.
    - [x] **Hierarchy Normalization:**
        - [x] Logical levels should be `0` (top-level), `1` (child), and `2` (grandchild).
        - [x] Indentations deeper than level 2 should be flattened to level 2.
        - [x] The original raw indentation must be stored separately to preserve user formatting on rewrites.
    - [x] **Deterministic IDs:**
        - [x] Tasks without an explicit `^block-id` should receive a stable, deterministic ID.
        - [x] This ID should be generated from a hash of the vault-relative file path and the line number.
        - [x] `randomUUID()` must not be used for this purpose.
    - [x] **Parent Linking:**
        - [x] A task's `parentId` should correctly point to the deterministic ID of its parent.
        - [x] Ensure the parent stack correctly handles both open and completed tasks (`- [ ]` and `- [x]`).

## 4. Focused Service Tests

Add new tests to cover the changes and prevent regressions.

- [x] **Create `packages/service/tests/config.test.ts`**
    - [x] Test `getCacheDirectory` for both `production` and `development` environments.
    - [x] Test `getDatabasePath` for both environments.
    - [x] Test that paths are correctly constructed based on the provided `configDir`.

- [ ] **Create `packages/service/tests/bootstrap.test.ts`**
    - [ ] Write an integration test that simulates `server.ts` startup.
    - [ ] Mock `bootstrapVault` and verify it's called with the correct `cacheDirectory` and `databasePath` derived from an outside config dir, not the vault path.

- [ ] **Create `packages/service/tests/native-host.test.ts`**
    - [ ] Test `installNativeHostManifest` to ensure the output manifest file content includes `allowed_extensions` with the correct extension ID.

- [ ] **Update `packages/service/tests/tasks.test.ts` (or `vault.test.ts`)**
    - [ ] Add a test case for a zero-indentation task.
    - [ ] Add test cases for deeply nested tasks to verify level-2 flattening.
    - [ ] Add a test to scan a file, then scan it again, and confirm the deterministic IDs for tasks without block IDs are identical.
    - [ ] Add a test to verify a child task's `parentId` matches its parent's deterministic ID.

## 5. Final Validation

Once all implementation and testing work is complete, perform a final sanity check.

- [ ] **Run all tests:**
    ```bash
    bun test
    ```
- [ ] **Run all typechecks:**
    ```bash
    bun run typecheck
    ```
- [ ] **Review all changes:**
    ```bash
    git diff --stat
    git diff
    ```
- [ ] **Confirm no temporary or debug files are staged for commit.**