import type { Via } from "./adapters.ts";
import catalog from "./catalog.json" with { type: "json" };

// `relay`: the page refuses browsers, so read it through our relay. `health`: it publishes a component summary.
// `via`: how to read `url`. A feed unless it says otherwise (see lib/adapters.ts).
export type Source = { id: string; name: string; url: string; page: string; category: string; domain?: string; relay?: boolean; health?: boolean; via?: Via };

// Hand-checked entries, including pages whose feeds sit at unusual addresses (AWS, Google Cloud, GitLab, Slack).
const HAND: Source[] = [
  { id: "github", name: "GitHub", category: "Dev tools", url: "https://www.githubstatus.com/history.rss", page: "https://www.githubstatus.com" },
  { id: "gitlab", name: "GitLab", category: "Dev tools", url: "https://status.gitlab.com/pages/5b36dc6502d06804c08349f7/rss", page: "https://status.gitlab.com" },
  { id: "npm", name: "npm", category: "Dev tools", url: "https://status.npmjs.org/history.rss", page: "https://status.npmjs.org" },
  { id: "sentry", name: "Sentry", category: "Dev tools", url: "https://status.sentry.io/history.rss", page: "https://status.sentry.io" },
  { id: "vercel", name: "Vercel", category: "Hosting", url: "https://www.vercel-status.com/history.rss", page: "https://www.vercel-status.com" },
  { id: "netlify", name: "Netlify", category: "Hosting", url: "https://www.netlifystatus.com/history.rss", page: "https://www.netlifystatus.com" },
  { id: "render", name: "Render", category: "Hosting", url: "https://status.render.com/history.rss", page: "https://status.render.com" },
  { id: "fly", name: "Fly.io", category: "Hosting", url: "https://status.fly.io/history.rss", page: "https://status.fly.io" },
  { id: "supabase", name: "Supabase", category: "Hosting", url: "https://status.supabase.com/history.rss", page: "https://status.supabase.com" },
  { id: "cloudflare", name: "Cloudflare", category: "Cloud", url: "https://www.cloudflarestatus.com/history.rss", page: "https://www.cloudflarestatus.com" },
  { id: "aws", name: "AWS", category: "Cloud", url: "https://status.aws.amazon.com/rss/all.rss", page: "https://health.aws.amazon.com/health/status" },
  // Microsoft: three public sources, each its own format. See docs/adapters.md for what the Microsoft 365 one covers.
  { id: "m365", name: "Microsoft 365", category: "Productivity", domain: "microsoft.com", url: "https://status.cloud.microsoft/api/posts/m365Consumer", page: "https://status.cloud.microsoft", via: "m365" },
  { id: "azure", name: "Azure", category: "Cloud", domain: "azure.microsoft.com", url: "https://azure.status.microsoft/en-us/status/feed/", page: "https://azure.status.microsoft/en-us/status/", via: "azure" },
  { id: "azuredevops", name: "Azure DevOps", category: "Dev tools", domain: "dev.azure.com", url: "https://status.dev.azure.com/_apis/status/health?api-version=7.1-preview.1", page: "https://status.dev.azure.com", via: "azuredevops" },
  // Suites, each one vendor whose events name the products they touch (`parts`).
  { id: "googleworkspace", name: "Google Workspace", category: "Productivity", domain: "workspace.google.com", url: "https://www.google.com/appsstatus/dashboard/incidents.json", page: "https://www.google.com/appsstatus/dashboard", via: "google" },
  { id: "salesforce", name: "Salesforce", category: "Marketing", domain: "salesforce.com", url: "https://api.status.salesforce.com/v1/incidents/active", page: "https://status.salesforce.com", via: "salesforce" },
  { id: "apple", name: "Apple services", category: "Productivity", domain: "apple.com", url: "https://www.apple.com/support/systemstatus/data/system_status_en_US.js", page: "https://www.apple.com/support/systemstatus/", via: "apple", relay: true },
  { id: "appledeveloper", name: "Apple Developer", category: "Dev tools", domain: "developer.apple.com", url: "https://www.apple.com/support/systemstatus/data/developer/system_status_en_US.js", page: "https://developer.apple.com/system-status/", via: "apple", relay: true },
  { id: "adobe", name: "Adobe", category: "Design", domain: "adobe.com", url: "https://data.status.adobe.com/adobestatus/StatusEvents", page: "https://status.adobe.com", via: "adobe", relay: true },
  { id: "zendesk", name: "Zendesk", category: "Support", domain: "zendesk.com", url: "https://status.zendesk.com/api/ssp/incidents.json?days_back=30", page: "https://status.zendesk.com", via: "zendesk", relay: true },
  // Pages with a data file of their own and no feed.
  { id: "algolia", name: "Algolia", category: "Dev tools", domain: "algolia.com", url: "https://status.algolia.com/2/status/service/all/period/current", page: "https://status.algolia.com", via: "algolia" },
  { id: "amplitude", name: "Amplitude", category: "Analytics", domain: "amplitude.com", url: "https://status.amplitude.com/api/incidents/history", page: "https://status.amplitude.com", via: "amplitude", relay: true },
  { id: "docusign", name: "Docusign", category: "Productivity", domain: "docusign.com", url: "https://health.docusign.com/production/1ds/ssg/apps/health/dynamic/incidents.json", page: "https://health.docusign.com/status", via: "docusign" },
  { id: "gcp", name: "Google Cloud", category: "Cloud", url: "https://status.cloud.google.com/en/feed.atom", page: "https://status.cloud.google.com" },
  { id: "openai", name: "OpenAI", category: "AI", url: "https://status.openai.com/history.rss", page: "https://status.openai.com" },
  { id: "anthropic", name: "Claude", category: "AI", url: "https://status.claude.com/history.rss", page: "https://status.claude.com" },
  { id: "slack", name: "Slack", category: "Communication", url: "https://slack-status.com/feed/rss", page: "https://slack-status.com" },
  { id: "discord", name: "Discord", category: "Communication", url: "https://www.discordstatus.com/history.rss", page: "https://www.discordstatus.com" },
  { id: "zoom", name: "Zoom", category: "Communication", url: "https://status.zoom.us/history.rss", page: "https://status.zoom.us" },
  { id: "figma", name: "Figma", category: "Design", url: "https://status.figma.com/history.rss", page: "https://status.figma.com" },
];

// Statuspage-hosted pages with feeds switched off. Their summary file still answers, so they are read from that.
const sp = (id: string, name: string, category: string, domain: string, host: string, relay = false): Source => ({
  id, name, category, domain, page: `https://${host}`, url: `https://${host}/api/v2/summary.json`, via: "statuspage", health: !relay, ...(relay && { relay }),
});
const SUMMARY: Source[] = [
  sp("airtable", "Airtable", "Productivity", "airtable.com", "status.airtable.com"),
  sp("appsflyer", "AppsFlyer", "Analytics", "appsflyer.com", "status.appsflyer.com"),
  sp("codemagic", "Codemagic", "Dev tools", "codemagic.io", "status.codemagic.io"),
  sp("dbtcloud", "dbt Cloud", "Data", "getdbt.com", "status.getdbt.com"),
  sp("dialpad", "Dialpad", "Communication", "dialpad.com", "status.dialpad.com"),
  sp("elevenlabs", "ElevenLabs", "AI", "elevenlabs.io", "status.elevenlabs.io"),
  sp("fivetran", "Fivetran", "Data", "fivetran.com", "status.fivetran.com", true),
  sp("godaddy", "GoDaddy", "Hosting", "godaddy.com", "status.godaddy.com"),
  sp("gusto", "Gusto", "HR", "gusto.com", "status.gusto.com"),
  sp("miro", "Miro", "Design", "miro.com", "status.miro.com"),
  sp("mistral", "Mistral", "AI", "mistral.ai", "status.mistral.ai", true),
  sp("quickbooks", "QuickBooks", "Payments", "intuit.com", "status.quickbooks.intuit.com"),
  sp("recurly", "Recurly", "Payments", "recurly.com", "status.recurly.com"),
  sp("shopify", "Shopify", "Commerce", "shopify.com", "www.shopifystatus.com"),
  sp("square", "Square", "Payments", "squareup.com", "www.issquareup.com"),
  sp("statuscake", "StatusCake", "Monitoring", "statuscake.com", "status.statuscake.com"),
  sp("zoominfo", "ZoomInfo", "Marketing", "zoominfo.com", "status.zoominfo.com"),
  sp("6sense", "6sense", "Marketing", "6sense.com", "status.6sense.com"),
  sp("chilipiper", "Chili Piper", "Marketing", "chilipiper.com", "status.chilipiper.com"),
  sp("coinmarketcap", "CoinMarketCap", "Data", "coinmarketcap.com", "status.coinmarketcap.com"),
  sp("documenso", "Documenso", "Productivity", "documenso.com", "status.documenso.com"),
  sp("globale", "Global-e", "Commerce", "global-e.com", "status.global-e.com"),
  sp("highspot", "Highspot", "Marketing", "highspot.com", "status.highspot.com"),
  sp("homepl", "home.pl", "Hosting", "home.pl", "status.home.pl"),
  sp("netsuite", "NetSuite", "Payments", "netsuite.com", "status.netsuite.com"),
  sp("nexusmods", "Nexus Mods", "Media", "nexusmods.com", "nexusmods.statuspage.io"),
  sp("particlehealth", "Particle Health", "Data", "particlehealth.com", "status.particlehealth.com"),
  sp("qualtrics", "Qualtrics", "Analytics", "qualtrics.com", "status.qualtrics.com"),
  sp("scribd", "Scribd", "Media", "scribd.com", "scribd.statuspage.io"),
  sp("simplepractice", "SimplePractice", "Data", "simplepractice.com", "www.simplepracticestatus.com"),
  sp("splashtop", "Splashtop", "Productivity", "splashtop.com", "status.splashtop.com"),
  sp("tasklet", "Tasklet", "AI", "tasklet.ai", "status.tasklet.ai"),
  sp("termius", "Termius", "Dev tools", "termius.com", "status.termius.com"),
  sp("toast", "Toast", "Payments", "toasttab.com", "status.toasttab.com"),
  sp("udemy", "Udemy", "Productivity", "udemy.com", "status.udemy.com"),
  sp("vim", "Vim", "Data", "getvim.com", "status.getvim.com"),
  sp("wetransfer", "WeTransfer", "Productivity", "wetransfer.com", "status.wetransfer.com"),
  sp("agilitycms", "Agility CMS", "Dev tools", "agilitycms.com", "status.agilitycms.com"),
  sp("arcticwolf", "Arctic Wolf", "Security", "arcticwolf.com", "status.arcticwolf.com"),
  sp("dixa", "Dixa", "Support", "dixa.io", "status.dixa.io"),
  sp("ecwid", "Ecwid", "Commerce", "ecwid.com", "status.ecwid.com"),
  sp("finix", "Finix", "Payments", "finix.com", "status.finix.com"),
  sp("hevodata", "Hevo Data", "Data", "hevodata.com", "status.hevodata.com"),
  sp("increase", "Increase", "Payments", "increase.com", "status.increase.com"),
  sp("mendio", "Mend.io", "Security", "mend.io", "status.mend.io"),
  sp("personio", "Personio", "HR", "personio.de", "status.personio.de"),
  sp("sentinelone", "SentinelOne", "Security", "sentinelone.com", "status.sentinelone.com"),
  // Intercom's page moved to finstatus.com, which has no summary list. Its incident history is in the same shape.
  { id: "intercom", name: "Intercom", category: "Support", domain: "intercom.com", page: "https://www.finstatus.com", url: "https://www.finstatus.com/api/v2/incidents.json", via: "statuspage" },
];

// Pages hosted on Better Stack. Its data file says outright whether a report is finished, where the feed leaves us guessing from words.
const BETTER = new Set(
  "codesandbox framer appwrite zeabur huggingface togetherai qdrant modal vapi turso polar strapi meilisearch betterstack plausible raycast tally apollo triggerdev chromatic runpod transistor hookdeck firecrawl".split(" "),
);
// Vendors with a data file of their own, found in the December 2026 survey: [adapter, address, needs the relay].
// A path is read from the vendor's status page host.
const DATA: Record<string, [Via, string, boolean?]> = {
  posthog: ["posthog", "/api/status", true],
  laravelforge: ["ohdear", "/json"],
  lemonsqueezy: ["ohdear", "/json"],
  fathom: ["ohdear", "/json"],
  firebase: ["google", "/incidents.json"],
  slack: ["slack", "/api/v2.0.0/history"],
  heroku: ["heroku", "/api/v4/incidents?limit=15"],
  xai: ["statuspage", "https://data.x.ai/status/incidents.json"],
  webex: ["statuspage", "/index.json", true],
};
const viaPlatform = (c: Source): Source => {
  const [via, at, relay] = DATA[c.id] ?? (BETTER.has(c.id) ? ["betterstack", "/index.json"] : []);
  return via && at ? { ...c, url: at.startsWith("/") ? new URL(c.page).origin + at : at, via, relay: relay || undefined } : c;
};

// The rest comes from scripts/build-catalog.mjs, which finds and verifies feeds. Hand-checked entries win.
const key = (s: Source) => s.name.toLowerCase();
const FIRST = [...HAND, ...SUMMARY];
const taken = new Set(FIRST.flatMap((h) => [h.id, key(h), new URL(h.page).hostname]));
export const POPULAR: Source[] = [
  ...FIRST.map(viaPlatform),
  ...(catalog as Source[]).filter((c) => !taken.has(c.id) && !taken.has(key(c)) && !taken.has(new URL(c.page).hostname)).map(viaPlatform),
].sort((a, b) => a.name.localeCompare(b.name));

export const DEFAULT_IDS = ["github", "vercel", "cloudflare", "openai", "anthropic", "slack"];
