import { ApifyClient } from "apify-client";
import { createClient } from "@supabase/supabase-js";
import ws from "ws";
import dotenv from "dotenv";

dotenv.config();

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_ANON_KEY,
  { realtime: { transport: ws } }
);

const apifyClient = new ApifyClient({
  token: process.env.APIFY_API_TOKEN,
});

const campaignId = process.argv[2];

async function run() {
  const { data: searches } = await supabase
    .from("campaign_searches")
    .select("*")
    .eq("campaign_id", campaignId)
    .eq("status", "pending")
    .limit(1);

  if (!searches || searches.length === 0) {
    console.log("No pending searches.");
    return;
  }

  const search = searches[0];

  console.log("🔎 Running search:", search.search_query);

  const apifyRun = await apifyClient
    .actor("harvestapi/linkedin-profile-search")
    .call({
      searchQuery: search.search_query,
      maxItems: 10,
    });

  const { items } = await apifyClient
    .dataset(apifyRun.defaultDatasetId)
    .listItems();

  console.log(`✅ Found ${items.length} profiles`);

  for (const item of items) {
    const fullName =
      `${item.firstName || ""} ${item.lastName || ""}`.trim() ||
      item.fullName ||
      item.publicIdentifier ||
      "Unknown";

    const role = item.currentPosition?.title || item.headline || "";

    const company =
      item.currentPosition?.companyName ||
      item.currentPosition?.company ||
      item.experience?.[0]?.companyName ||
      "";

    const linkedinUrl = item.linkedinUrl || "";

    if (!linkedinUrl) continue;

    const { error } = await supabase.from("prospects").insert([
      {
        campaign_id: campaignId,
        name: fullName,
        company,
        role,
        linkedin_url: linkedinUrl,
        status: "candidate",
      },
    ]);

    if (error) {
      console.log("SAVE PROSPECT ERROR:", error.message);
      continue;
    }

    console.log("✅ Saved prospect:", fullName);
  }

  await supabase
    .from("campaign_searches")
    .update({ status: "done" })
    .eq("id", search.id);

  console.log("✅ Search marked as done.");
}

run();