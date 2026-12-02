import { fileURLToPath } from "node:url";
import { runLoginDemoReset } from "./seed.js";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runLoginDemoReset()
    .then((result) => {
      // eslint-disable-next-line no-console
      console.log(
        `Login Demo reset complete: removed ${result.deletedWorkspaces} workspaces, ${result.deletedUsers} users, ${result.deletedSessions} sessions.`,
      );
    })
    .catch((err) => {
      // eslint-disable-next-line no-console
      console.error("Login Demo reset failed:", err);
      process.exit(1);
    });
}
