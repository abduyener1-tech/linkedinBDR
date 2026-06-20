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

async function getNextPendingProspect() {
  const { data, error } = await supabase
    .from("prospects")
    .select("*")
    .eq("status", "pending_connection")
    .order("updated_at", { ascending: true })
    .limit(1);

  if (error) {
    console.log("GET PENDING ERROR:", error);
    return null;
  }

  if (!data || data.length === 0) {
    console.log("No pending_connection prospect found.");
    return null;
  }

  return data[0];
}

async function refreshUpdatedAt(prospectId) {
  const { error } = await supabase
    .from("prospects")
    .update({ updated_at: new Date().toISOString() })
    .eq("id", prospectId);

  if (error) {
    console.log("UPDATE UPDATED_AT ERROR:", error);
  } else {
    console.log("✅ updated_at refreshed");
  }
}

async function run() {
  const prospect = await getNextPendingProspect();
  if (!prospect) return;

  console.log("👤 Checking:", prospect.name);
  console.log("🔗 LinkedIn:", prospect.linkedin_url);

  const browser = await chromium.launch({ headless: false });

  const context = await browser.newContext({
    storageState: "linkedin-auth.json",
  });

  const page = await context.newPage();

  try {
    await page.goto(prospect.linkedin_url, {
      waitUntil: "domcontentloaded",
    });

    await page.waitForTimeout(6000);

    const bodyText = await page.locator("body").innerText();

    const isConnected =
      bodyText.includes("1er") ||
      bodyText.includes("1st");

    const isPending =
      bodyText.includes("En attente") ||
      bodyText.includes("Pending");

    console.log("isConnected:", isConnected);
    console.log("isPending:", isPending);

    if (isConnected && !isPending) {
      await supabase
        .from("prospects")
        .update({
          status: "connected",
          updated_at: new Date().toISOString(),
        })
        .eq("id", prospect.id);

      console.log("✅ Prospect accepted connection. Status = connected");
    } else {
      console.log("⏳ Still pending.");
      await refreshUpdatedAt(prospect.id);
    }

    await page.waitForTimeout(3000);
    await browser.close();
  } catch (error) {
    console.log("CHECK CONNECTION ERROR:", error.message);
    await refreshUpdatedAt(prospect.id);
    await browser.close();
  }
}

run();