import { chromium } from "playwright";
import { createClient } from "@supabase/supabase-js";
import ws from "ws";
import dotenv from "dotenv";

dotenv.config();

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_ANON_KEY,
  { realtime: { transport: ws } }
);

async function getNextProspect() {
  const { data, error } = await supabase
    .from("prospects")
    .select("*")
    .eq("status", "dm_ready")
    .order("created_at", { ascending: true })
    .limit(1);

  if (error) {
    console.log("GET PROSPECT ERROR:", error);
    return null;
  }

  if (!data || data.length === 0) {
    console.log("No dm_ready prospect found.");
    return null;
  }

  return data[0];
}

async function run() {
  const prospect = await getNextProspect();
  if (!prospect) return;

  console.log("👤 Prospect:", prospect.name);
  console.log("🔗 LinkedIn:", prospect.linkedin_url);

  const browser = await chromium.launch({ headless: false });

  const context = await browser.newContext({
    storageState: "linkedin-auth.json",
  });

  const page = await context.newPage();

  await page.goto(prospect.linkedin_url, {
    waitUntil: "domcontentloaded",
  });

  await page.waitForTimeout(5000);

  const connectButton = page
    .locator("main section")
    .first()
    .locator(
      'button[aria-label*="Inviter"], button:has-text("Se connecter"), button:has-text("Connect")'
    )
    .first();

  await connectButton.click({ timeout: 15000 });

  await page.waitForTimeout(3000);

  const sendWithoutNoteButton = page
    .locator(
      'button:has-text("Envoyer sans note"), button:has-text("Send without a note")'
    )
    .first();

  await sendWithoutNoteButton.click({ timeout: 15000 });

  await supabase
    .from("prospects")
    .update({ status: "pending_connection" })
    .eq("id", prospect.id);

  console.log("✅ Connection request sent.");
  console.log("✅ Prospect status updated to pending_connection.");

  await page.waitForTimeout(3000);
  await browser.close();
}

run();