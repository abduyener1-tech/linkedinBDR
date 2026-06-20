import { exec } from "child_process";

const NODE =
  "/Users/abduyener/.nvm/versions/node/v20.20.2/bin/node";

const CAMPAIGN_ID =
  "386b1a3b-d1d2-4d76-aabe-d7a8c55a92fe";

function runCommand(command) {
  return new Promise((resolve) => {
    console.log(`\n▶️ Running: ${command}\n`);

    exec(command, (error, stdout, stderr) => {
      if (stdout) console.log(stdout);

      if (stderr) {
        console.log(stderr);
      }

      if (error) {
        console.log(`❌ Error running: ${command}`);
      }

      resolve();
    });
  });
}

async function runDailyAgent() {
  console.log("🚀 Starting LinkedIn SDR daily run");

  await runCommand(
    `${NODE} generate-targeting-strategy.js "${CAMPAIGN_ID}"`
  );

  await runCommand(
    `${NODE} generate-searches.js "${CAMPAIGN_ID}"`
  );

  await runCommand(
    `${NODE} run-campaign-searches.js "${CAMPAIGN_ID}"`
  );

  // Refill pipeline
  await runCommand(
    `${NODE} index.js signal-engine "${CAMPAIGN_ID}"`
  );

  await runCommand(
    `${NODE} index.js monitor-signals "${CAMPAIGN_ID}"`
  );

  await runCommand(
    `${NODE} index.js process-qualified "${CAMPAIGN_ID}"`
  );

  // Check accepted connections
  await runCommand(
    `${NODE} linkedin-check-connections.js`
  );

  // Send DM to connected prospects
  await runCommand(
    `${NODE} linkedin-send-dm.js`
  );

  await runCommand(
    `${NODE} linkedin-check-replies.js`
  );

  // Send one new invitation
  await runCommand(
    `${NODE} linkedin-connect.js`
  );

  console.log("✅ Daily run finished");
}

runDailyAgent();