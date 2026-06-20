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

async function getNextConnectedProspect() {
  const { data, error } = await supabase
    .from("prospects")
    .select("*")
    .eq("status", "connected")
    .order("created_at", { ascending: true })
    .limit(1);

  if (error) {
    console.log("GET CONNECTED ERROR:", error);
    return null;
  }

  if (!data || data.length === 0) {
    console.log("No connected prospect found.");
    return null;
  }

  return data[0];
}

async function getDraftMessage(prospectId) {
  const { data, error } = await supabase
    .from("messages")
    .select("*")
    .eq("prospect_id", prospectId)
    .eq("status", "draft")
    .eq("direction", "outbound")
    .order("created_at", { ascending: false })
    .limit(1);

  if (error) {
    console.log("GET MESSAGE ERROR:", error);
    return null;
  }

  if (!data || data.length === 0) {
    console.log("No draft message found for prospect.");
    return null;
  }

  return data[0];
}

async function updateProspectStatus(prospectId, status) {
  await supabase.from("prospects").update({ status }).eq("id", prospectId);
}

async function updateMessageStatus(messageId, status) {
  await supabase.from("messages").update({ status }).eq("id", messageId);
}

async function screenshot(page, name) {
  await page.screenshot({ path: name, fullPage: true });
  console.log(`📸 Screenshot saved: ${name}`);
}

async function clickMessageButton(page) {
  // 1. Bouton principal "Message" dans le header gauche
  const messageCandidates = page.locator('text="Message"');
  const count = await messageCandidates.count();

  console.log("MESSAGE TEXT COUNT:", count);

  for (let i = 0; i < count; i++) {
    const candidate = messageCandidates.nth(i);
    const box = await candidate.boundingBox();

    if (!box) continue;

    console.log("MESSAGE CANDIDATE", i, box);

    // zone header profil, pas les suggestions à droite
    if (box.x < 500 && box.y < 750) {
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(4000);
      console.log("✅ Main message clicked");
      return true;
    }
  }

  // 2. Fallback menu "..."
  const moreCandidates = page.locator('main button[aria-label="Plus"]');
  const moreCount = await moreCandidates.count();

  console.log("MORE BUTTON COUNT:", moreCount);

  for (let i = 0; i < moreCount; i++) {
    const candidate = moreCandidates.nth(i);
    const box = await candidate.boundingBox();

    if (!box) continue;

    console.log("MORE CANDIDATE", i, box);

    if (box.x < 500 && box.y < 750) {
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(1500);
      console.log("✅ Header more clicked");

      const menuMessage = page.locator('text="Message"');
      const menuCount = await menuMessage.count();

      console.log("MENU MESSAGE COUNT:", menuCount);

      for (let j = 0; j < menuCount; j++) {
        const item = menuMessage.nth(j);
        const itemBox = await item.boundingBox();

        if (!itemBox) continue;

        console.log("MENU MESSAGE CANDIDATE", j, itemBox);

        if (itemBox.x < 700 && itemBox.y < 850) {
          await page.mouse.click(
            itemBox.x + itemBox.width / 2,
            itemBox.y + itemBox.height / 2
          );
          await page.waitForTimeout(4000);
          console.log("✅ Menu message clicked");
          return true;
        }
      }
    }
  }

  return false;
}

async function typeMessage(page, content) {
  await page.waitForTimeout(4000);

  const editors = page.locator('[contenteditable="true"]');
  const count = await editors.count();

  console.log("EDITOR COUNT:", count);

  if (count === 0) return false;

  const editor = editors.last();

  await editor.click({ timeout: 10000 });
  await page.keyboard.insertText(content);

  console.log("✅ Message typed");
  return true;
}

async function clickSend(page) {
  await page.waitForTimeout(1500);

  const sendButtons = page.locator(
    'button:has-text("Envoyer"), button:has-text("Send")'
  );

  const count = await sendButtons.count();
  console.log("SEND BUTTON COUNT:", count);

  for (let i = count - 1; i >= 0; i--) {
    const button = sendButtons.nth(i);
    const box = await button.boundingBox();

    if (!box) continue;

    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    console.log("✅ Send clicked");
    return true;
  }

  return false;
}

async function run() {
  const prospect = await getNextConnectedProspect();
  if (!prospect) return;

  const message = await getDraftMessage(prospect.id);
  if (!message) return;

  console.log("👤 Prospect:", prospect.name);
  console.log("🔗 LinkedIn:", prospect.linkedin_url);
  console.log("💬 Message:", message.content);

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

    const messageOpened = await clickMessageButton(page);

    if (!messageOpened) {
      console.log("❌ Could not open message box.");
      await screenshot(page, "dm-error.png");
      await updateProspectStatus(prospect.id, "dm_failed");
      await browser.close();
      return;
    }

    const typed = await typeMessage(page, message.content);

    if (!typed) {
      console.log("❌ Could not type message.");
      await screenshot(page, "dm-error.png");
      await updateProspectStatus(prospect.id, "dm_failed");
      await browser.close();
      return;
    }

    const sent = await clickSend(page);

    if (!sent) {
      console.log("❌ Could not send DM.");
      await screenshot(page, "dm-error.png");
      await updateProspectStatus(prospect.id, "dm_failed");
      await browser.close();
      return;
    }

    await updateMessageStatus(message.id, "sent");
    await updateProspectStatus(prospect.id, "dm_sent");

    console.log("✅ DM sent.");
    console.log("✅ Message status = sent.");
    console.log("✅ Prospect status = dm_sent.");

    await page.waitForTimeout(3000);
    await browser.close();
  } catch (error) {
    console.log("DM SEND ERROR:", error.message);
    await screenshot(page, "dm-error.png");
    await updateProspectStatus(prospect.id, "dm_failed");
    await browser.close();
  }
}

run();