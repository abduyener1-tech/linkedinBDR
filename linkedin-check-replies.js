import { chromium } from "playwright";
import { createClient } from "@supabase/supabase-js";
import ws from "ws";
import dotenv from "dotenv";
import { sendReplyNotification } from "./send-reply-notification.js";

dotenv.config();

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_ANON_KEY,
  { realtime: { transport: ws } }
);

const MY_NAME = "Abdu Yener";

async function getNextDmSentProspect() {
  const { data } = await supabase
    .from("prospects")
    .select("*")
    .eq("status", "dm_sent")
    .order("updated_at", { ascending: true })
    .limit(1);

  return data?.[0] || null;
}

async function updateProspectStatus(prospectId, status) {
  await supabase.from("prospects").update({ status }).eq("id", prospectId);
}

async function openMessageBox(page) {
  const candidates = page.locator('text="Message"');
  const count = await candidates.count();

  for (let i = 0; i < count; i++) {
    const box = await candidates.nth(i).boundingBox();
    if (box && box.x < 500 && box.y < 750) {
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(5000);
      return true;
    }
  }

  return false;
}

async function run() {
  const prospect = await getNextDmSentProspect();
  if (!prospect) {
    console.log("No dm_sent prospect found.");
    return;
  }

  console.log("👤 Checking replies for:", prospect.name);

  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({ storageState: "linkedin-auth.json" });
  const page = await context.newPage();

  try {
    await page.goto(prospect.linkedin_url, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(6000);

    const opened = await openMessageBox(page);

    if (!opened) {
      console.log("❌ Could not open message box.");
      await browser.close();
      return;
    }

    const messages = await page
      .locator('[class*="msg-s-message-list__event"]')
      .evaluateAll((els) =>
        els.map((el) => ({
          text: el.innerText,
        }))
      );

    if (!messages.length) {
      console.log("No messages found.");
      await browser.close();
      return;
    }

    const lastMessage = messages[messages.length - 1].text;

    if (lastMessage.includes(MY_NAME)) {
      console.log("No reply detected.");
      await supabase
        .from("prospects")
        .update({ updated_at: new Date().toISOString() })
        .eq("id", prospect.id);
      await browser.close();
      return;
    }

    await supabase.from("linkedin_replies").insert([
      {
        prospect_id: prospect.id,
        message_text: lastMessage,
        reply_type: "unknown",
      },
    ]);

    await updateProspectStatus(prospect.id, "replied");

    await sendReplyNotification(prospect, lastMessage);

    console.log("✅ Reply detected.");
    console.log("✅ Prospect status = replied.");
    console.log("✅ Email notification sent.");

    await browser.close();
  } catch (error) {
    console.log("CHECK REPLIES ERROR:", error.message);
    await browser.close();
  }
}

run();