import OpenAI from "openai";
import { createClient } from "@supabase/supabase-js";
import ws from "ws";
import dotenv from "dotenv";

dotenv.config();

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_ANON_KEY,
  { realtime: { transport: ws } }
);

const campaignId = process.argv[2];

if (!campaignId) {
  console.log("Usage: node generate-targeting-strategy.js CAMPAIGN_ID");
  process.exit(1);
}

async function run() {
  const { data: campaign, error } = await supabase
    .from("campaigns")
    .select("*")
    .eq("id", campaignId)
    .single();

  if (error) {
    console.log("GET CAMPAIGN ERROR:", error);
    return;
  }

  const response = await openai.chat.completions.create({
    model: "gpt-4.1-mini",
    messages: [
      {
        role: "system",
        content: `
You are a senior B2B outbound strategist.

Create a precise targeting strategy from the campaign offer and ICP.

Return:
- Ideal target titles
- Company types
- Geography
- Must-have criteria
- Exclusions
- Buying signals to monitor
- LinkedIn search angles
- Qualification rules

Be strict. Do not broaden the ICP.
`,
      },
      {
        role: "user",
        content: `
Offer:
${campaign.offer}

ICP:
${campaign.icp}
`,
      },
    ],
  });

  const strategy = response.choices[0].message.content;

  const { error: updateError } = await supabase
    .from("campaigns")
    .update({ targeting_strategy: strategy })
    .eq("id", campaignId);

  if (updateError) {
    console.log("SAVE STRATEGY ERROR:", updateError);
    return;
  }

  console.log("✅ Targeting strategy generated:");
  console.log(strategy);
}

run();