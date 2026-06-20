import { chromium } from "playwright";
import { createClient } from "@supabase/supabase-js";
import ws from "ws";
import dotenv from "dotenv";

dotenv.config();

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_ANON_KEY,
  {
    realtime: {
      transport: ws,
    },
  }
);

async function getNextDraftMessage() {
  const { data, error } = await supabase
    .from("messages")
    .select("*")
    .eq("status", "draft")
    .eq("direction", "outbound")
    .order("created_at", { ascending: true })
    .limit(1);

  if (error) {
    console.log("GET MESSAGE ERROR:", error);
    return null;
  }

  if (!data || data.length === 0) {
    console.log("No draft message found.");
    return null;
  }

  return data[0];
}

async function getProspect(prospectId) {
  const { data, error } = await supabase
    .from("prospects")
    .select("*")
    .eq("id", prospectId)
    .single();

  if (error) {
    console.log("GET PROSPECT ERROR:", error);
    return null;
  }

  return data;
}

async function run() {
  const message = await getNextDraftMessage();

  if (!message) return;

  const prospect = await getProspect(message.prospect_id);

  if (!prospect) return;

  console.log("\n👤 Prospect:");
  console.log(prospect.name);
  console.log(prospect.linkedin_url);

  console.log("\n💬 Message:");
  console.log(message.content);

  const browser = await chromium.launch({
    headless: false,
  });

  const context = await browser.newContext({
    storageState: "linkedin-auth.json",
  });

  const page = await context.newPage();

  await page.goto(prospect.linkedin_url, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForTimeout(3000);

  await page.waitForTimeout(5000);

  const profileMessageButton = page
    .locator('main a:has-text("Message"), main button:has-text("Message")')
    .last();

  await profileMessageButton.click({ timeout: 10000 });

  await page.waitForTimeout(5000);

  console.log("✅ Profile Message button clicked");

  await page.waitForTimeout(5000);

  console.log("URL:", page.url());

  const title = await page.title();
  console.log("TITLE:", title);
  
  console.log("✅ Message box opened");

  await page.waitForTimeout(3000);

  console.log("\n✅ Message window opened");
  console.log("Vérifie que la conversation LinkedIn s'ouvre bien.");
  console.log("On ne colle pas encore le message.");
  console.log("Ctrl+C quand tu as fini.");
}

run();