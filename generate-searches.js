import OpenAI from "openai";
import { createClient } from "@supabase/supabase-js";
import ws from "ws";
import dotenv from "dotenv";

dotenv.config();

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_ANON_KEY,
  { realtime: { transport: ws } }
);

const campaignId = process.argv[2];

if (!campaignId) {
  console.log("Usage: node generate-searches.js CAMPAIGN_ID");
  process.exit(1);
}

async function getCampaign(campaignId) {
  const { data, error } = await supabase
    .from("campaigns")
    .select("*")
    .eq("id", campaignId)
    .single();

  if (error) {
    console.log("GET CAMPAIGN ERROR:", error);
    return null;
  }

  return data;
}

function safeJsonParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    const match = text.match(/\[[\s\S]*\]/);
    if (!match) return null;
    return JSON.parse(match[0]);
  }
}

async function generateSearchQueries(campaign) {
  const response = await openai.chat.completions.create({
    model: "gpt-4.1-mini",
    messages: [
      {
        role: "system",
        content: `
You are a senior B2B outbound strategist.

Return only valid JSON array.

Each item must be:
{
  "search_query": "...",
  "reason": "..."
}

Rules:
- Generate 25 search queries
- Queries must be short LinkedIn-style keyword searches
- Respect the ICP and targeting strategy strictly
- Stay inside the ICP industry
- If ICP says B2B SaaS, every query must include SaaS or B2B software
- Do not invent unrelated industries
- Exclude public companies, unicorns, enterprise companies, agencies, freelancers, consultants, manufacturing, ecommerce, logistics unless explicitly mentioned in ICP
- If ICP says 1-20 employees, focus on early-stage, bootstrapped, seed, small team, founder-led
- Do not use boolean operators like AND/OR
- Do not use quotes
- Avoid duplicate queries
- Prefer English queries for Europe unless ICP says French-only
- Include some French queries if the ICP mentions France or French market
`,
      },
      {
        role: "user",
        content: `
Campaign:
Name: ${campaign.name}

Offer:
${campaign.offer}

ICP:
${campaign.icp}

Targeting strategy:
${campaign.targeting_strategy}

Generate LinkedIn search queries for finding prospects.
`,
      },
    ],
  });

  const text = response.choices[0].message.content;
  return safeJsonParse(text);
}

async function saveSearchQueries(campaignId, queries) {
  for (const item of queries) {
    if (!item.search_query) continue;

    const cleanQuery = item.search_query.trim();

    const { data: existing } = await supabase
      .from("campaign_searches")
      .select("id")
      .eq("campaign_id", campaignId)
      .eq("search_query", cleanQuery)
      .limit(1);

    if (existing && existing.length > 0) {
      console.log("⏭️ Already exists:", cleanQuery);
      continue;
    }

    const { error } = await supabase.from("campaign_searches").insert([
      {
        campaign_id: campaignId,
        search_query: cleanQuery,
        status: "pending",
      },
    ]);

    if (error) {
      console.log("SAVE SEARCH ERROR:", error);
      continue;
    }

    console.log("✅ Saved search:", cleanQuery, "-", item.reason);
  }
}

async function run() {
  const campaign = await getCampaign(campaignId);
  if (!campaign) return;

  console.log("📁 Campaign:");
  console.log(campaign);

  const queries = await generateSearchQueries(campaign);

  if (!queries || !Array.isArray(queries)) {
    console.log("❌ Could not parse generated searches.");
    return;
  }

  await saveSearchQueries(campaignId, queries);

  console.log("✅ Search generation finished.");
}

run();