import { ApifyClient } from "apify-client";
import axios from "axios";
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
  {
    realtime: {
      transport: ws,
    },
  }
);

const apifyClient = new ApifyClient({
  token: process.env.APIFY_API_TOKEN,
});

const command = process.argv[2];

function parseJSON(text) {
  try {
    return JSON.parse(text);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) throw new Error("No valid JSON found");
    return JSON.parse(match[0]);
  }
}

async function monitorSignals(campaignId) {
  const { data: prospects, error } = await supabase
    .from("prospects")
    .select("*")
    .eq("campaign_id", campaignId)
    .limit(20);

  if (error) {
    console.log(error);
    return;
  }

  for (const prospect of prospects) {
    const response = await openai.chat.completions.create({
      model: "gpt-4.1-mini",
      messages: [
        {
          role: "system",
          content: `
You are a B2B signal detection engine.

Return only valid JSON:

{
  "signal_type": "",
  "signal_value": "",
  "confidence": 0
}

Possible signals:
- hiring
- growth
- founder
- ai_company
- sales_expansion
- product_launch
- leadership
- none

Confidence must be between 0 and 100.
`,
        },
        {
          role: "user",
          content: JSON.stringify(prospect),
        },
      ],
    });

    const signal = parseJSON(
      response.choices[0].message.content
    );

    if (signal.signal_type === "none") {
      continue;
    }

    await supabase.from("signal_events").insert([
      {
        prospect_id: prospect.id,
        signal_type: signal.signal_type,
        signal_value: signal.signal_value,
        confidence: signal.confidence,
      },
    ]);

    console.log(
      `✅ ${prospect.name} -> ${signal.signal_type} (${signal.confidence})`
    );
  }
}

async function reviewDMs() {
  const { data: messages, error } = await supabase
    .from("messages")
    .select("*")
    .eq("status", "draft")
    .order("created_at", { ascending: false })
    .limit(20);

  if (error) {
    console.log("GET DMS ERROR:", error);
    return;
  }

  if (!messages || messages.length === 0) {
    console.log("No draft DMs found.");
    return;
  }

  for (const message of messages) {
    const { data: prospect } = await supabase
      .from("prospects")
      .select("*")
      .eq("id", message.prospect_id)
      .single();

    const { data: signals } = await supabase
      .from("signals")
      .select("*")
      .eq("prospect_id", message.prospect_id)
      .order("created_at", { ascending: false })
      .limit(1);

    console.log("\n----------------------------");
    console.log("👤 Prospect:", prospect?.name);
    console.log("🏢 Company:", prospect?.company);
    console.log("💼 Role:", prospect?.role);
    console.log("🔗 LinkedIn:", prospect?.linkedin_url);
    console.log("🌍 Language:", message.language);

    console.log("\n📡 Signal:");
    console.log(signals?.[0]?.signal_type, "-", signals?.[0]?.signal_value);

    console.log("\n💬 DM:");
    console.log(message.content);
    console.log("----------------------------\n");
  }
}

async function processQualified(campaignId) {
  const { data: prospects, error } = await supabase
    .from("prospects")
    .select("*")
    .eq("campaign_id", campaignId)
    .eq("status", "qualified")
    .limit(5);

  if (error) {
    console.log("GET QUALIFIED ERROR:", error);
    return;
  }

  if (!prospects || prospects.length === 0) {
    console.log("No qualified prospects found.");
    return;
  }

  console.log(`✅ Found ${prospects.length} qualified prospects`);

  for (const prospect of prospects) {
    console.log(`\n🔎 Researching ${prospect.name}`);

    await generateResearch(prospect.id);
    await generateLinkedInDM(prospect.id);

    await supabase
      .from("prospects")
      .update({ status: "dm_ready" })
      .eq("id", prospect.id);

    console.log(`✅ DM ready for ${prospect.name}`);
  }
}

async function qualifyCandidate(prospect) {
  const response = await openai.chat.completions.create({
    model: "gpt-4.1-mini",
    messages: [
      {
        role: "system",
        content: `
You are a strict B2B ICP qualification engine.

Return only valid JSON:

{
  "decision": "qualified",
  "signal_type": "founder",
  "signal_value": "Short reason",
  "priority": "P1"
}

Allowed decision:
- qualified
- rejected

Allowed signal_type:
- founder
- ceo
- b2b_saas
- growth
- sales_need
- none

Rules:
- Qualify only if the prospect matches the campaign ICP.
- Reject agencies, freelancers, consultants, irrelevant industries, B2C profiles, and non-SaaS profiles.
- Be strict.
- If uncertain, reject.
- priority must be P1, P2, or P3.
`,
      },
      {
        role: "user",
        content: JSON.stringify(prospect, null, 2),
      },
    ],
  });

  return parseJSON(response.choices[0].message.content);
}

async function runSignalEngine(campaignId) {
  const { data: candidates, error } = await supabase
    .from("prospects")
    .select("*")
    .eq("campaign_id", campaignId)
    .eq("status", "candidate")
    .limit(5);

  if (error) {
    console.log("GET CANDIDATES ERROR:", error);
    return;
  }

  if (!candidates || candidates.length === 0) {
    console.log("No candidates found.");
    return;
  }

  for (const prospect of candidates) {
    console.log(`\n🔍 Qualifying: ${prospect.name}`);

    const result = await qualifyCandidate(prospect);

    console.log(result);

    await supabase.from("signals").insert([
      {
        prospect_id: prospect.id,
        signal_type: result.signal_type,
        signal_value: result.signal_value,
        priority: result.priority,
      },
    ]);

    await supabase
      .from("prospects")
      .update({ status: result.decision })
      .eq("id", prospect.id);

    console.log(`✅ ${prospect.name} => ${result.decision}`);
  }
}

async function importApifyLinkedin(campaignId) {
  try {
    const { data: campaign, error: campaignError } = await supabase
      .from("campaigns")
      .select("*")
      .eq("id", campaignId)
      .single();

    if (campaignError) {
      console.log("GET CAMPAIGN ERROR:", campaignError);
      return;
    }

    console.log("📁 Campaign:");
    console.log(campaign);

    const run = await apifyClient
      .actor("harvestapi/linkedin-profile-search")
      .call({
        searchQuery: campaign.icp,
        maxItems: 20,
      });

    const { items } = await apifyClient
      .dataset(run.defaultDatasetId)
      .listItems();

    console.log(`✅ Found ${items.length} profiles`);

    for (const item of items) {
      const firstName = item.firstName || "";
      const lastName = item.lastName || "";

      const fullName =
        `${firstName} ${lastName}`.trim() ||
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

      const { data: prospect, error: prospectError } = await supabase
        .from("prospects")
        .insert([
          {
            campaign_id: campaignId,
            name: fullName,
            company,
            role,
            linkedin_url: linkedinUrl,
            status: "candidate",
          },
        ])
        .select()
        .single();

      if (prospectError) {
        console.log("SAVE PROSPECT ERROR:", prospectError);
        continue;
      }

      await supabase.from("signals").insert([
        {
          prospect_id: prospect.id,
          signal_type: "apify_linkedin_search",
          signal_value: `Matched ICP search: ${campaign.icp}`,
          priority: "P2",
        },
      ]);

      console.log(`✅ Saved: ${fullName}`);
    }

    console.log("🎉 Import finished");
  } catch (error) {
    console.log("IMPORT APIFY ERROR:");
    console.log(error);
  }
}

async function createCampaign(name, offer, icp) {
  const { data, error } = await supabase
    .from("campaigns")
    .insert([{ name, offer, icp }])
    .select()
    .single();

  if (error) {
    console.log("CREATE CAMPAIGN ERROR:", error);
    return;
  }

  console.log("✅ Campaign created:");
  console.log(data);
}

async function addProspect(
  campaignId,
  name,
  company,
  role,
  linkedinUrl,
  signalType,
  signalValue
) {
  const { data: prospect, error: prospectError } = await supabase
    .from("prospects")
    .insert([
      {
        campaign_id: campaignId,
        name,
        company,
        role,
        linkedin_url: linkedinUrl,
      },
    ])
    .select()
    .single();

  if (prospectError) {
    console.log("CREATE PROSPECT ERROR:", prospectError);
    return;
  }

  const { error: signalError } = await supabase.from("signals").insert([
    {
      prospect_id: prospect.id,
      signal_type: signalType,
      signal_value: signalValue,
      priority: "P1",
    },
  ]);

  if (signalError) {
    console.log("CREATE SIGNAL ERROR:", signalError);
    return;
  }

  console.log("✅ Prospect + signal created:");
  console.log(prospect);
}

async function generateResearch(prospectId) {
  const { data: prospect, error: prospectError } = await supabase
    .from("prospects")
    .select("*")
    .eq("id", prospectId)
    .single();

  if (prospectError) {
    console.log("GET PROSPECT ERROR:", prospectError);
    return;
  }

  const { data: signals } = await supabase
    .from("signals")
    .select("*")
    .eq("prospect_id", prospectId);

  const response = await openai.chat.completions.create({
    model: "gpt-4.1-mini",
    messages: [
      {
        role: "system",
        content: `
You are a B2B sales research agent.

Create a short research dossier for a LinkedIn prospect.

Return:
- Company summary
- Likely pain points
- Recent activity
- Research notes

Be concrete. No fluff.
`,
      },
      {
        role: "user",
        content: `
Prospect:
${JSON.stringify(prospect, null, 2)}

Signals:
${JSON.stringify(signals, null, 2)}
`,
      },
    ],
  });

  const researchText = response.choices[0].message.content;

  const { data, error } = await supabase
    .from("research")
    .insert([
      {
        prospect_id: prospectId,
        company_summary: researchText,
        pain_points: researchText,
        recent_activity: researchText,
        research_notes: researchText,
      },
    ])
    .select()
    .single();

  if (error) {
    console.log("SAVE RESEARCH ERROR:", error);
    return;
  }

  await supabase
    .from("prospects")
    .update({ status: "researched" })
    .eq("id", prospectId);

  console.log("✅ Research generated:");
  console.log(data);
}

async function generateLinkedInDM(prospectId) {
  const { data: prospect, error: prospectError } = await supabase
    .from("prospects")
    .select("*")
    .eq("id", prospectId)
    .single();

  if (prospectError) {
    console.log("GET PROSPECT ERROR:", prospectError);
    return;
  }

  const { data: campaign } = await supabase
    .from("campaigns")
    .select("*")
    .eq("id", prospect.campaign_id)
    .single();

  const { data: research } = await supabase
    .from("research")
    .select("*")
    .eq("prospect_id", prospectId)
    .order("created_at", { ascending: false })
    .limit(1);
  
  const { data: signalEvents } = await supabase
  	.from("signal_events")
 	.select("*")
  	.eq("prospect_id", prospectId)
 	.order("created_at", { ascending: false })
 	.limit(3);

  const firstName = prospect.name.split(" ")[0];

  const response = await openai.chat.completions.create({
    model: "gpt-4.1-mini",
    messages: [
      {
        role: "system",
        content: `
You write direct B2B LinkedIn DMs.

Return only valid JSON:

{
  "language": "fr",
  "message": "..."
}

Rules:
- Detect the prospect language from role, company, research, and location if available
- If uncertain, use English
- Write the DM in the prospect's language
- Use this structure:
  1. "J’ai vu que..." / "I saw that..." with a specific observation
  2. "Nous lançons..." / "We are launching..." using the campaign offer
  3. Explain the concrete business outcome
  4. Soft CTA: ask if we can show what we are building, so they can see what others in their sector are starting to use
- Direct
- Natural
- The first line MUST be exactly:
  Bonjour FIRST_NAME,

- If writing in English:
  Hi FIRST_NAME,

- Put an empty line after the greeting.
- Use the prospect first name only
- Put a line break after the greeting
- Never invent facts
- Only mention observations explicitly present in Prospect, Research, or Signal Events
- If no strong observation exists, use a generic opener
- Never start directly with "J’ai vu"
- Founder-to-founder
- No hype
- No emojis
- No exclamation marks
- Max 70 words
`,
      },
      {
        role: "user",
        content: `
Campaign:
${JSON.stringify(campaign, null, 2)}

Prospect:
${JSON.stringify(prospect, null, 2)}

First name:
${firstName}

Research:
${JSON.stringify(research, null, 2)}

Signal events:
${JSON.stringify(signalEvents, null, 2)}

Write the first LinkedIn DM.

The first line MUST be:
Bonjour ${firstName},

if the message is in French.

Or:

Hi ${firstName},

if the message is in English.
`,
      },
    ],
  });

  const result = response.choices[0].message.content;
  const parsed = parseJSON(result);

  const { data, error } = await supabase
    .from("messages")
    .insert([
      {
        prospect_id: prospectId,
        direction: "outbound",
        message_type: "dm_1",
        content: parsed.message,
        language: parsed.language,
        status: "draft",
      },
    ])
    .select()
    .single();

  if (error) {
    console.log("SAVE MESSAGE ERROR:", error);
    return;
  }

  console.log("✅ LinkedIn DM draft created:");
  console.log(data);
}

async function testApify() {
  try {
    const user = await apifyClient.user().get();
    console.log("✅ APIFY CONNECTED");
    console.log(user);
  } catch (error) {
    console.log("APIFY ERROR:");
    console.log(error);
  }
}

async function testApifyLinkedIn() {
  try {
    const run = await apifyClient
      .actor("harvestapi/linkedin-profile-search")
      .call({
        searchQuery: "CEO SaaS France",
        maxItems: 5,
      });

    const { items } = await apifyClient
      .dataset(run.defaultDatasetId)
      .listItems();

    const simplified = items.map((item) => ({
      name: `${item.firstName || ""} ${item.lastName || ""}`.trim(),
      headline: item.headline,
      linkedin_url: item.linkedinUrl,
      company:
        item.currentPosition?.companyName ||
        item.currentPosition?.company ||
        item.experience?.[0]?.companyName ||
        "",
      raw_keys: Object.keys(item),
    }));

    console.log("✅ SIMPLIFIED RESULTS:");
    console.log(JSON.stringify(simplified, null, 2));
  } catch (error) {
    console.log("APIFY LINKEDIN ERROR:");
    console.log(error);
  }
}

async function testContactOut() {
  try {
    const response = await axios.post(
      "https://api.contactout.com/v1/people/search",
      {
        title: "CEO",
        location: "France",
        limit: 5,
      },
      {
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          token: process.env.CONTACTOUT_API_KEY,
        },
      }
    );

    console.log("CONTACTOUT RESPONSE:");
    console.log(JSON.stringify(response.data, null, 2));
  } catch (error) {
    console.log("CONTACTOUT STATUS:", error.response?.status);
    console.log("CONTACTOUT DATA:", error.response?.data);
    console.log("CONTACTOUT MESSAGE:", error.message);
  }
}

async function importApolloProspects(campaignId) {
  try {
    const { data: campaign, error: campaignError } = await supabase
      .from("campaigns")
      .select("*")
      .eq("id", campaignId)
      .single();

    if (campaignError) {
      console.log("GET CAMPAIGN ERROR:", campaignError);
      return;
    }

    const response = await axios.post(
      "https://api.apollo.io/api/v1/mixed_people/search",
      {
        person_titles: ["CEO", "Founder", "Co-Founder"],
        person_locations: ["France"],
        per_page: 10,
        page: 1,
      },
      {
        headers: {
          "Content-Type": "application/json",
          "x-api-key": process.env.APOLLO_API_KEY,
        },
      }
    );

    const people = response.data.people || [];

    console.log(`✅ Apollo found ${people.length} people`);
  } catch (error) {
    console.log("APOLLO ERROR STATUS:", error.response?.status);
    console.log("APOLLO ERROR DATA:", error.response?.data);
    console.log("APOLLO ERROR MESSAGE:", error.message);
  }
}

async function run() {
  if (command === "monitor-signals") {
    const campaignId = process.argv[3];
    await monitorSignals(campaignId);
    return;
} 
  if (command === "review-dms") {
    await reviewDMs();
    return;
  }

  if (command === "process-qualified") {
    const campaignId = process.argv[3];
    await processQualified(campaignId);
    return;
  }

  if (command === "signal-engine") {
    const campaignId = process.argv[3];
    await runSignalEngine(campaignId);
    return;
  }

  if (command === "test-apify-linkedin") {
    await testApifyLinkedIn();
    return;
  }

  if (command === "test-apify") {
    await testApify();
    return;
  }

  if (command === "import-apify-linkedin") {
    const campaignId = process.argv[3];
    await importApifyLinkedin(campaignId);
    return;
  }

  if (command === "test-contactout") {
    await testContactOut();
    return;
  }

  if (command === "create-campaign") {
    const name = process.argv[3];
    const offer = process.argv[4];
    const icp = process.argv[5];

    await createCampaign(name, offer, icp);
    return;
  }

  if (command === "add-prospect") {
    const campaignId = process.argv[3];
    const name = process.argv[4];
    const company = process.argv[5];
    const role = process.argv[6];
    const linkedinUrl = process.argv[7];
    const signalType = process.argv[8];
    const signalValue = process.argv[9];

    await addProspect(
      campaignId,
      name,
      company,
      role,
      linkedinUrl,
      signalType,
      signalValue
    );
    return;
  }

  if (command === "research") {
    const prospectId = process.argv[3];
    await generateResearch(prospectId);
    return;
  }

  if (command === "dm") {
    const prospectId = process.argv[3];
    await generateLinkedInDM(prospectId);
    return;
  }

  if (command === "import-apollo") {
    const campaignId = process.argv[3];
    await importApolloProspects(campaignId);
    return;
  }

  console.log(`
Commands:

create-campaign:
node index.js create-campaign "Campaign Name" "Offer" "ICP"

import-apify-linkedin:
node index.js import-apify-linkedin "campaign_id"

signal-engine:
node index.js signal-engine "campaign_id"

process-qualified:
node index.js process-qualified "campaign_id"

review-dms:
node index.js review-dms

dm:
node index.js dm "prospect_id"
`);
}

run();