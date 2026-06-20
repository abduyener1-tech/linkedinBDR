import { chromium } from "playwright";

const browser = await chromium.launch({
  headless: false,
});

const context = await browser.newContext();
const page = await context.newPage();

await page.goto("https://www.linkedin.com/login");

console.log("Connecte-toi à LinkedIn manuellement.");
console.log("Quand tu es connecté, reviens ici et appuie sur Entrée.");

process.stdin.once("data", async () => {
  await context.storageState({ path: "linkedin-auth.json" });
  console.log("✅ Session LinkedIn sauvegardée dans linkedin-auth.json");
  await browser.close();
  process.exit();
});