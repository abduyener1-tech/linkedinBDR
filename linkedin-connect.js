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

async function countTodayConnections() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const { count, error } = await supabase
    .from("linkedin_actions")
    .select("*", { count: "exact", head: true })
    .eq("action_type", "connection_sent")
    .gte("created_at", today.toISOString());

  if (error) {
    console.log("COUNT CONNECTIONS ERROR:", error);
    return 999;
  }

  return count || 0;
}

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

async function updateProspectStatus(prospectId, status) {
  await supabase.from("prospects").update({ status }).eq("id", prospectId);
}

async function screenshot(page, name) {
  await page.screenshot({
    path: name,
    fullPage: true,
  });
  console.log(`📸 Screenshot saved: ${name}`);
}

async function clickProfileConnect(page, prospectName) {
  // 1. Essayer bouton principal "Se connecter"
  const directCandidates = page.locator('text="Se connecter"');
  const directCount = await directCandidates.count();

  console.log("CONNECT TEXT COUNT:", directCount);

  for (let i = 0; i < directCount; i++) {
    const candidate = directCandidates.nth(i);
    const box = await candidate.boundingBox();

    if (!box) continue;

    console.log("CONNECT CANDIDATE", i, box);

    // bouton principal du header, zone gauche/haute
    if (box.x < 450 && box.y < 750) {
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(3000);
      console.log("✅ Main connect clicked");
      return true;
    }
  }

  // 2. Si pas de bouton principal, cliquer sur le "..." du header
  const moreCandidates = page.locator('main button[aria-label="Plus"]');
  const moreCount = await moreCandidates.count();

  console.log("MORE BUTTON COUNT:", moreCount);

  for (let i = 0; i < moreCount; i++) {
    const candidate = moreCandidates.nth(i);
    const box = await candidate.boundingBox();

    if (!box) continue;

    console.log("MORE CANDIDATE", i, box);

    // bouton "..." du header, zone gauche/haute
    if (box.x < 500 && box.y < 750) {
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(1500);
      console.log("✅ Header more clicked");

      const menuConnect = page.locator('text="Se connecter"');
      const menuCount = await menuConnect.count();

      console.log("MENU CONNECT COUNT:", menuCount);

      for (let j = 0; j < menuCount; j++) {
        const item = menuConnect.nth(j);
        const itemBox = await item.boundingBox();

        if (!itemBox) continue;

        console.log("MENU CONNECT CANDIDATE", j, itemBox);

        // item du menu proche du header
        if (itemBox.x < 700 && itemBox.y < 850) {
          await page.mouse.click(
            itemBox.x + itemBox.width / 2,
            itemBox.y + itemBox.height / 2
          );
          await page.waitForTimeout(3000);
          console.log("✅ Menu connect clicked");
          return true;
        }
      }
    }
  }

  return false;
}

async function clickSendWithoutNote(page) {
  await page.waitForTimeout(2500);

  const sendWithoutNote = page
    .locator(
      'button:has-text("Envoyer sans note"), button:has-text("Send without a note")'
    )
    .first();

  if (await sendWithoutNote.count()) {
    try {
      await sendWithoutNote.click({ timeout: 8000 });
      console.log("✅ Sent without note");
      return true;
    } catch {}
  }

  const modalSend = page
    .locator('[role="dialog"] button')
    .filter({ hasText: /Envoyer|Send/i })
    .first();

  if (await modalSend.count()) {
    try {
      await modalSend.click({ timeout: 8000 });
      console.log("✅ Modal send clicked");
      return true;
    } catch {}
  }

  return false;
}

async function run() {
  const prospect = await getNextProspect();
  if (!prospect) return;

  const todayConnections = await countTodayConnections();

  if (todayConnections >= 7) {
    console.log("Daily connection limit reached.");
    return;
  }

  console.log("👤 Prospect:", prospect.name);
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

    const connected = await clickProfileConnect(page, prospect.name);

    if (!connected) {
      console.log("❌ Could not click profile connect.");
      await screenshot(page, "connect-error.png");
      await updateProspectStatus(prospect.id, "connect_failed");
      await page.waitForTimeout(15000);
      await browser.close();
      return;
    }

    const sent = await clickSendWithoutNote(page);

    if (!sent) {
      console.log("❌ Could not send invitation.");
      await screenshot(page, "connect-error.png");
      await updateProspectStatus(prospect.id, "connect_failed");
      await page.waitForTimeout(15000);
      await browser.close();
      return;
    }

await page.waitForTimeout(4000);

const bodyText = await page.locator("body").innerText();

const invitationReallySent =
  bodyText.includes("En attente") ||
  bodyText.includes("Pending") ||
  bodyText.includes("Invitation envoyée");

if (!invitationReallySent) {
  console.log("❌ Invitation not confirmed on page.");

  await screenshot(page, "connect-error.png");

  await updateProspectStatus(prospect.id, "connect_failed");
  await page.waitForTimeout(15000);
  await browser.close();
  return;
}

await updateProspectStatus(prospect.id, "pending_connection");

await supabase.from("linkedin_actions").insert([
  {
    prospect_id: prospect.id,
    action_type: "connection_sent",
  },
]);

console.log("✅ Connection request confirmed.");
console.log("✅ Prospect status updated to pending_connection.");

    await page.waitForTimeout(3000);
    await browser.close();
  } catch (error) {
    console.log("CONNECT ERROR:", error.message);
    await screenshot(page, "connect-error.png");
    await updateProspectStatus(prospect.id, "connect_failed");
    await page.waitForTimeout(15000);
    await browser.close();
  }
}

run();