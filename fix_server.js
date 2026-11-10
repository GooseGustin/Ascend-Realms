const fs = require('fs');
const path = 'c:/Users/HP/Documents/development/projects/productivity/ascend-realms/packages/service/src/server.ts';
const content = fs.readFileSync(path, 'utf8');

// Find the section from 'const poll = setInterval' to before 'let server:'
const startIdx = content.indexOf('const poll = setInterval');
const endIdx = content.indexOf('\n  let server:', startIdx);
const oldSection = content.slice(startIdx, endIdx);

// Build new section - poll separated from auto-commit
const newSection = `const poll = setInterval(() => {
    void scanVault(database.database, vault).catch((error: unknown) =>
      logger.log(
        "warn",
        \`Vault scan failed: \${error instanceof Error ? error.message : String(error)}\`,
      ),
    );
  }, 30_000);

  const AUTO_COMMIT_INTERVAL_MS = options.autoCommitInterval ?? 15 * 60 * 1000;
  let commitInProgress = false;
  const autoCommit = async () => {
    if (commitInProgress) return;
    commitInProgress = true;
    try {
      const status = git.gitStatus(vault, database.database);
      if (status.dirty > 0) {
        await git.gitCommitAll(vault, database.database, git.buildCommitMessage(status.dirty));
        await git.gitSync(vault, database.database);
      }
    } catch (error) {
      logger.log("warn", \`Auto-commit failed: \${error instanceof Error ? error.message : String(error)}\`);
    } finally {
      commitInProgress = false;
    }
  };
  const commitTimer = setInterval(() => {
    void autoCommit();
  }, AUTO_COMMIT_INTERVAL_MS);`;

if (startIdx >= 0 && endIdx >= 0) {
  const newContent = content.slice(0, startIdx) + newSection + content.slice(endIdx);
  fs.writeFileSync(path, newContent);
  console.log('Fixed!');
} else {
  console.log('Could not find section boundaries');
}