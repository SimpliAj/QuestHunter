const axios = require('axios');
const dotenv = require('dotenv');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const os = require('os');

dotenv.config();

const QUESTS_JSON_URL = 'https://raw.githubusercontent.com/aamiaa/discord-api-diff/refs/heads/main/quests.json';
const QUESTS_API_URL = 'https://api.discordquest.com/api/quests';
// Third fallback. As of 2026-12-19 this mirror is the stale one (last start 2026-11-20) while
// discordquest.com and aamiaa update again; the stale-source alert below reports which feed lags.
const QUESTS_JSON_URL_2 = 'https://raw.githubusercontent.com/lucifer-reborn/All-Discord-Quests/main/quests.json';
// 2026-10-19, user-reported (no new quests posted since Oct 16): 'localhost' resolves to
// ::1 first on this box, but index.js's webhook server only binds 127.0.0.1 -- every POST
// here hit ECONNREFUSED on the IPv6 loopback and silently never reached the bot. Pin the
// literal IPv4 address so this can't regress even if WEBHOOK_URL is ever unset again.
const WEBHOOK_URL = process.env.WEBHOOK_URL || 'http://127.0.0.1:3001/webhook/quests';
const ERROR_WEBHOOK = process.env.ERROR_WEBHOOK;
const NOTIFICATION_CHANNEL_ID = process.env.NOTIFICATION_CHANNEL_ID;
const SCAN_INTERVAL = parseInt(process.env.SCRAPER_INTERVAL) || 1800000; // 30 min default

const NOTIFIED_QUESTS_FILE = path.join(__dirname, 'data', 'notified_quests.json');
const LAST_SCAN_FILE = path.join(__dirname, 'data', 'last_scan.json');
const GIF_CACHE_FILE = path.join(__dirname, 'data', 'gif_cache.json');

// GIF cache: questId -> Discord CDN URL
let gifCache = {};
try {
  if (fs.existsSync(GIF_CACHE_FILE)) gifCache = JSON.parse(fs.readFileSync(GIF_CACHE_FILE, 'utf8'));
} catch (e) {}

function saveGifCache() {
  try { fs.writeFileSync(GIF_CACHE_FILE, JSON.stringify(gifCache, null, 2)); } catch (e) {}
}

const GIF_SERVE_DIR = process.env.GIF_SERVE_DIR || path.join(__dirname, 'public', 'gifs');
const GIF_SERVE_URL = process.env.GIF_SERVE_URL || null;

async function convertMp4ToGif(mp4Url, cacheKey) {
  if (gifCache[cacheKey]) return gifCache[cacheKey];
  if (!GIF_SERVE_URL) return null;

  const tmpMp4 = path.join(os.tmpdir(), `tdm_${cacheKey}.mp4`);
  const outGif = path.join(GIF_SERVE_DIR, `${cacheKey}.gif`);

  try {
    fs.mkdirSync(GIF_SERVE_DIR, { recursive: true });

    // Download MP4
    const resp = await axios.get(mp4Url, { responseType: 'arraybuffer', timeout: 30000 });
    fs.writeFileSync(tmpMp4, Buffer.from(resp.data));

    // High-quality GIF: palettegen for full 256-color palette, 24fps, 400px
    await new Promise((resolve, reject) => {
      execFile('ffmpeg', [
        '-y', '-i', tmpMp4,
        '-filter_complex',
        '[0:v] fps=24,scale=400:-1:flags=lanczos,split [a][b];[a] palettegen=max_colors=256:stats_mode=single [p];[b][p] paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle',
        outGif
      ], { timeout: 60000 }, (err) => err ? reject(err) : resolve());
    });

    const url = `${GIF_SERVE_URL}/${cacheKey}.gif`;
    gifCache[cacheKey] = url;
    saveGifCache();
    console.log(`  🎞️  GIF converted & served at ${url}`);
    return url;
  } catch (e) {
    console.warn(`  ⚠️  GIF conversion failed for ${cacheKey}: ${e.message}`);
  } finally {
    try { fs.unlinkSync(tmpMp4); } catch {}
  }
  return null;
}

const TASK_LABELS = {
  WATCH_VIDEO: 'Video',
  WATCH_VIDEO_ON_DESKTOP: 'Video (Desktop)',
  WATCH_VIDEO_ON_MOBILE: 'Video (Mobile)',
  PLAY_ON_DESKTOP: 'Desktop',
  STREAM_ON_DESKTOP: 'Desktop (Stream)',
  PLAY_ON_MOBILE: 'Mobile',
  PLAY_ON_PLAYSTATION: 'PlayStation',
  PLAY_ON_XBOX: 'Xbox',
  PLAY_ON_SWITCH: 'Switch',
  COMPLETE_ACHIEVEMENT: 'Achievement',
  PLAY_ACTIVITY: 'Activity',
  ACHIEVEMENT_IN_ACTIVITY: 'Achievement (Activity)',
};

async function sendErrorAlert(title, description, severity = 'warning') {
  if (!ERROR_WEBHOOK) return;
  const colors = { critical: 0xFF0000, warning: 0xFFA500, info: 0x3498DB };
  try {
    await axios.post(ERROR_WEBHOOK, {
      embeds: [{
        title: `🚨 ${title}`,
        description,
        color: colors[severity] || colors.warning,
        timestamp: new Date().toISOString(),
        footer: { text: 'QuestFinder Error Alert' }
      }]
    });
  } catch (e) {
    console.error('❌ Failed to send error alert:', e.message);
  }
}

function loadNotifiedQuestIds() {
  try {
    if (fs.existsSync(NOTIFIED_QUESTS_FILE)) {
      return new Set(JSON.parse(fs.readFileSync(NOTIFIED_QUESTS_FILE, 'utf8')));
    }
  } catch (e) {
    console.warn('⚠️  Could not load notified quest IDs:', e.message);
  }
  return new Set();
}

function saveNotifiedQuestIds(ids) {
  try {
    fs.mkdirSync(path.dirname(NOTIFIED_QUESTS_FILE), { recursive: true });
    fs.writeFileSync(NOTIFIED_QUESTS_FILE, JSON.stringify(Array.from(ids), null, 2));
  } catch (e) {
    console.error('❌ Failed to save notified quest IDs:', e.message);
  }
}

function loadLastScanTime() {
  try {
    if (fs.existsSync(LAST_SCAN_FILE)) {
      return JSON.parse(fs.readFileSync(LAST_SCAN_FILE, 'utf8')).lastScanTime || 0;
    }
  } catch (e) {}
  return 0;
}

function saveLastScanTime() {
  try {
    fs.mkdirSync(path.dirname(LAST_SCAN_FILE), { recursive: true });
    fs.writeFileSync(LAST_SCAN_FILE, JSON.stringify({
      lastScanTime: Date.now(),
      lastScanDate: new Date().toISOString()
    }, null, 2));
  } catch (e) {
    console.error('❌ Failed to save last scan time:', e.message);
  }
}

let notifiedQuestIds = loadNotifiedQuestIds();

function parseReward(config) {
  const rewards = config.rewards_config?.rewards || config.rewards || [];
  if (rewards.length === 0) return null;

  const reward = rewards[0];

  // Discord Orbs
  if (reward.orb_quantity != null) {
    const base = reward.orb_quantity;
    const nitro = reward.premium_orb_quantity ?? Math.round(base * 1.2); // API now provides exact value
    return `${base} Discord Orbs (Nitro: ${nitro} Orbs)`;
  }

  // Named reward — detect if it's a Discord Avatar Decoration vs a game item
  const name = reward.messages?.name || reward.name;
  if (name) {
    const redemption = reward.messages?.redemption_instructions_by_platform?.['0'] || '';
    const isDecoration = /^(PLACEHOLDER|Default)$/i.test(redemption.trim());
    return isDecoration ? `${name} (Avatar Decoration)` : name;
  }

  return null;
}

function parseTasks(config) {
  const keys = Object.keys(config.task_config_v2?.tasks || config.task_config?.tasks || {});
  // Drop generic WATCH_VIDEO if a platform-specific variant is also present
  const hasSpecificVideo = keys.some(k => k === 'WATCH_VIDEO_ON_DESKTOP' || k === 'WATCH_VIDEO_ON_MOBILE');
  return keys
    .filter(k => !(k === 'WATCH_VIDEO' && hasSpecificVideo))
    .map(k => TASK_LABELS[k] || k);
}

function buildCdnUrl(questId, assetPath) {
  if (!assetPath) return null;
  // Some assets already include the full path e.g. "quests/123/456.mp4"
  if (assetPath.startsWith('quests/')) {
    return `https://cdn.discordapp.com/${assetPath}`;
  }
  return `https://cdn.discordapp.com/quests/${questId}/${assetPath}`;
}

const ORBS_GIF = 'https://cdn.discordapp.com/assets/content/eff35518172b971fa47c521ca21c7576d3a245433a669a6765f63b744b7b733a.webm?format=png';

const IMAGE_EXTS = /\.(png|jpg|jpeg|gif|webp)$/i;

async function getImageUrl(questId, config) {
  const rewards = config.rewards_config?.rewards || config.rewards || [];
  const r = rewards[0];

  // 1. Reward asset — static image → use directly
  if (r?.asset && IMAGE_EXTS.test(r.asset)) return buildCdnUrl(questId, r.asset);

  // 2. Reward asset is MP4 → convert to GIF (cached)
  if (r?.asset && /\.mp4$/i.test(r.asset)) {
    const mp4Url = buildCdnUrl(questId, r.asset);
    const gifUrl = await convertMp4ToGif(mp4Url, `${questId}_reward`);
    if (gifUrl) return gifUrl;
    // Fall through to static fallback if conversion fails
  }

  // 3. Orbs reward → Discord orbs icon
  if (r?.orb_quantity != null) return ORBS_GIF;

  // 4. Static fallback from assets
  const assets = config.assets || {};
  if (assets.quest_bar_hero && IMAGE_EXTS.test(assets.quest_bar_hero)) return buildCdnUrl(questId, assets.quest_bar_hero);
  if (assets.hero && IMAGE_EXTS.test(assets.hero)) return buildCdnUrl(questId, assets.hero);
  if (assets.game_tile_light) return buildCdnUrl(questId, assets.game_tile_light);
  if (assets.game_tile) return buildCdnUrl(questId, assets.game_tile);

  return ORBS_GIF;
}

function getHeroImageUrlWide(questId, config) {
  const assets = config.assets || {};
  if (assets.hero) return buildCdnUrl(questId, assets.hero);
  return null;
}

async function getRewardImageUrl(questId, config) {
  const rewards = config.rewards_config?.rewards || config.rewards || [];
  const r = rewards[0];
  // Reward asset from Discord CDN takes priority
  if (r?.asset && IMAGE_EXTS.test(r.asset)) return buildCdnUrl(questId, r.asset);
  if (r?.asset && /\.mp4$/i.test(r.asset)) {
    const mp4Url = buildCdnUrl(questId, r.asset);
    const gifUrl = await convertMp4ToGif(mp4Url, `${questId}_reward`);
    if (gifUrl) return gifUrl;
  }
  if (r?.orb_quantity != null) return ORBS_GIF;
  return null;
}

function getGameLogoUrl(questId, config) {
  const assets = config.assets || {};
  if (assets.logotype_light) return buildCdnUrl(questId, assets.logotype_light);
  if (assets.logotype) return buildCdnUrl(questId, assets.logotype);
  return null;
}

function detectLanguageCode(name) {
  if (!name) return null;
  if (/[가-힣ᄀ-ᇿ]/.test(name)) return 'KR';
  if (/[぀-ゟ゠-ヿ]/.test(name)) return 'JP';
  if (/[一-鿿]/.test(name)) return 'CN';
  if (/[Ѐ-ӿ]/.test(name)) return 'RU';
  if (/[؀-ۿ]/.test(name)) return 'AR';
  if (/bande.annonce|odyssée/i.test(name)) return 'FR';
  if (/zwiastun|odyseja|ę|ą|ś|ź|ż|ń/i.test(name)) return 'PL';
  if (/\b(die|der|das)\b/i.test(name) || /odyssee/i.test(name)) return 'DE';
  if (/odisseia/i.test(name)) return 'PT';
  if (/odissea/i.test(name)) return 'IT';
  if (/tráiler|la odis/i.test(name)) return 'ES';
  if (/trailer for the|ø|å|æ/i.test(name)) return 'DK';
  if (/\bvan\b|\bhet\b/i.test(name)) return 'NL';
  return null; // unknown — caller uses fallback label
}

// discordquest.com moved to `config_version: 2`, which flattens everything that used to
// live under `entry.config` (starts_at, expires_at, messages, assets, rewards_config,
// task_config_v2, application, cta_config) straight onto the entry. The GitHub mirror
// still serves the old nested shape. Reading only `entry.config` silently discarded every
// single entry from the API the moment it switched, leaving the bot running purely on the
// mirror — which lags — so nothing that started after the mirror's last update was ever
// seen. Accept both shapes.
function getQuestConfig(entry) {
  if (entry?.config) return entry.config;
  if (entry?.starts_at && entry?.expires_at) return entry;
  return null;
}

async function parseActiveQuests(allQuests) {
  const now = new Date();
  // Sort newest starts_at first so real/recent quests take priority over permanent demo quests
  const sorted = [...allQuests].sort((a, b) =>
    new Date(getQuestConfig(b)?.starts_at || 0) - new Date(getQuestConfig(a)?.starts_at || 0)
  );
  const active = [];
  const seenKeys = new Map();    // name+reward → index in active array
  const seenAltKeys = new Map(); // applicationId+expiresAt → index (catches language variants)

  for (const entry of sorted) {
    const config = getQuestConfig(entry);
    if (!config || !config.starts_at || !config.expires_at) continue;

    const startsAt = new Date(config.starts_at);
    const expiresAt = new Date(config.expires_at);

    const maxExpiry = new Date(now.getTime() + 180 * 24 * 60 * 60 * 1000);
    if (startsAt > now || expiresAt <= now || expiresAt > maxExpiry) continue;

    const questName = config.messages?.quest_name || '';
    if (/^\[TEST\]/i.test(questName)) {
      console.log(`  ⏭️  Skipping test quest: ${questName}`);
      continue;
    }

    const reward = parseReward(config);
    if (!reward) {
      console.warn(`  ⚠️  Quest ${entry.id} has no parseable reward, skipping`);
      continue;
    }

    // Build dedup keys
    const normalizedName = questName.replace(/\s+Quest$/i, '').trim();
    const dedupeKey = `${normalizedName}||${reward}`;
    // applicationId is identical across all language variants of the same quest.
    // BUT sponsored/video quests are all registered under Discord's own generic app
    // (545364944258990091, application.name === "Discord"), so applicationId+expiresAt
    // alone merged completely unrelated advertisers that happened to share an expiry
    // date (e.g. STAR WARS Zero Company + MARVEL SNAP + Mac Students all collapsed into
    // one post, so only one of them was ever announced). Narrow the key with the fields
    // that real language variants always share: same campaign start day, same reward and
    // same advertiser link (locale subdomain/query stripped).
    // Real language/placement variants of one campaign always share the exact same
    // schedule, the same task types AND targets, and the same reward SKU — they differ
    // only in localized name, artwork and tracking link. Two separate campaigns from the
    // same advertiser differ in at least one of those (e.g. MONOPOLY GO! wants a 29s
    // video and grants a Nitro bonus, MONOPOLY GO wants 39s and grants none).
    const applicationId = config.application?.id || config.application_id;
    const taskEntries = config.task_config_v2?.tasks || config.task_config?.tasks || {};
    const taskSignature = Object.entries(taskEntries)
      .map(([name, t]) => `${name}:${t?.target ?? ''}`)
      .sort()
      .join(',');
    const rewardSkus = (config.rewards_config?.rewards || [])
      .map(r => r.sku_id)
      .sort()
      .join(',');
    const altDedupeKey = applicationId
      ? [`app:${applicationId}`, config.expires_at, config.starts_at, taskSignature, rewardSkus].join('||')
      : null;

    // Check both keys — language variants share applicationId+expiresAt even if names differ
    const nameIdx = seenKeys.get(dedupeKey);
    const altIdx = altDedupeKey != null ? seenAltKeys.get(altDedupeKey) : undefined;
    const existingIdx = nameIdx ?? altIdx;

    const appLink = config.application?.link || config.application?.store_link || '';
    // application.name is registered in English; game_title is localized
    const name = config.messages?.quest_name || 'Unknown';
    const game = config.application?.name || config.messages?.game_title || 'Unknown';
    const isEnglishLink = /\/en[-_/]|\/en$/i.test(appLink);
    // Pure ASCII + no known non-English diacritics = likely English/neutral
    const isAsciiName = /^[\x20-\x7E]+$/.test(name + game);

    const code = detectLanguageCode(name);

    if (existingIdx != null) {
      const existing = active[existingIdx];
      if (!existing.allIds.includes(String(entry.id))) {
        existing.allIds.push(String(entry.id));
        const regionFlag = Array.isArray(entry.regions) && entry.regions.length > 0 ? entry.regions[0] : code;
        existing.allLinks.push({ id: String(entry.id), flag: regionFlag });
        // Collect regions from all language variants
        if (Array.isArray(entry.regions)) {
          if (!existing.regions) existing.regions = [];
          for (const r of entry.regions) {
            if (!existing.regions.includes(r)) existing.regions.push(r);
          }
        }
        // Prefer English variant for display: English app link > ASCII name > first seen
        const existingIsEnLink = existing._isEnglishLink;
        if (isEnglishLink && !existingIsEnLink) {
          existing.name = name;
          existing.game = game;
          existing._isEnglishLink = true;
          console.log(`  🇬🇧 Switched to English variant: "${name}"`);
        } else if (!existingIsEnLink && isAsciiName && !/^[\x20-\x7E]+$/.test(existing.name)) {
          existing.name = name;
          existing.game = game;
          console.log(`  🇬🇧 Switched to ASCII variant: "${name}"`);
        }
        console.log(`  🔗 Added lang variant ${entry.id} ("${questName}") to "${existing.name}"`);
      }
      continue;
    }

    const tasks = parseTasks(config);
    const imageUrl = await getImageUrl(entry.id, config);
    const heroImageUrl = getHeroImageUrlWide(entry.id, config);
    const rewardImageUrl = await getRewardImageUrl(entry.id, config);
    const gameLogo = getGameLogoUrl(entry.id, config);
    const publisher = config.messages?.game_publisher || null;
    const ctaLink = config.cta_config?.link || config.application?.link || null;

    const idx = active.length;
    seenKeys.set(dedupeKey, idx);
    if (altDedupeKey) seenAltKeys.set(altDedupeKey, idx);
    active.push({
      id: entry.id,
      allIds: [String(entry.id)],
      allLinks: [{ id: String(entry.id), flag: Array.isArray(entry.regions) && entry.regions.length > 0 ? entry.regions[0] : code }],
      name,
      game,
      publisher,
      reward,
      tasks,
      imageUrl,
      heroImageUrl,
      rewardImageUrl,
      gameLogo,
      ctaLink,
      startsAt: config.starts_at,
      expiresAt: config.expires_at,
      regions: Array.isArray(entry.regions) && entry.regions.length > 0 ? entry.regions : null,
      detectedAt: new Date().toLocaleString(),
      isNew: !notifiedQuestIds.has(String(entry.id)),
      _isEnglishLink: isEnglishLink,
    });
  }

  return active;
}

async function sendQuestsToBot(quests) {
  if (!NOTIFICATION_CHANNEL_ID) {
    console.warn('⚠️  NOTIFICATION_CHANNEL_ID not set');
    return false;
  }
  // startup.js spawns this scraper and index.js at the same time, so the initial scan
  // regularly beat the bot's webhook server to the port and was dropped with
  // ECONNREFUSED — after every restart the first scan was silently thrown away and
  // nothing could be announced until the next interval tick.
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      await axios.post(WEBHOOK_URL, {
        quests,
        channelId: NOTIFICATION_CHANNEL_ID,
        timestamp: new Date()
      }, { timeout: 15000 });
      console.log('✅ Quests sent to bot successfully');
      return true;
    } catch (e) {
      const retriable = e.code === 'ECONNREFUSED' || e.code === 'ECONNRESET';
      if (!retriable || attempt === 5) {
        console.error('❌ Failed to send quests to bot:', e.message);
        return false;
      }
      console.warn(`⚠️  Bot webhook not up yet (${e.code}), retry ${attempt}/4 in 10s...`);
      await new Promise(r => setTimeout(r, 10000));
    }
  }
  return false;
}

// New quests launch densely: across the 366 days to 2026-09-04 a healthy feed never went
// more than 4 days without a fresh starts_at (median 1). Backtesting the staleness curve
// over that window gives 0 false alarms at 5 days and 2 at 4, so 5 is the tightest
// threshold that still means "this feed has stopped moving" rather than "quiet week".
const SOURCE_STALE_DAYS = 5;
// fetchQuests runs every 15 min; without a cooldown a rotting source would alert ~96x/day
// and get muted by whoever reads the channel, which defeats the point.
const SOURCE_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const lastSourceAlertAt = new Map();

async function alertOncePerCooldown(key, title, message, severity) {
  if (Date.now() - (lastSourceAlertAt.get(key) || 0) < SOURCE_ALERT_COOLDOWN_MS) return;
  lastSourceAlertAt.set(key, Date.now());
  await sendErrorAlert(title, message, severity);
}

function newestStartsAt(entries) {
  let newest = null;
  for (const e of entries) {
    const s = getQuestConfig(e)?.starts_at;
    if (s && (!newest || s > newest)) newest = s;
  }
  return newest;
}

async function fetchFromSource(url, label, { quiet = false } = {}) {
  try {
    const response = await axios.get(url, { timeout: 15000 });
    const data = response.data;
    if (!Array.isArray(data)) throw new Error('Expected JSON array');
    // A source that returns rows we cannot read is worse than one that fails outright:
    // it looks healthy in the logs while contributing nothing. This is exactly how the
    // config_version 2 switch went unnoticed, so shout about it instead of shrugging.
    const usable = data.filter(e => getQuestConfig(e) !== null).length;
    const newest = newestStartsAt(data);
    const ageDays = newest ? (Date.now() - new Date(newest).getTime()) / 86400000 : null;
    if (quiet) return data;
    console.log(`📦 [${label}] ${data.length} quests loaded (${usable} parseable, newest start ${newest || 'n/a'}${ageDays === null ? '' : `, ${ageDays.toFixed(1)}d ago`})`);

    if (data.length > 0 && usable === 0) {
      const msg = `[${label}] returned ${data.length} entries but NONE are parseable — the source schema likely changed`;
      console.error(`❌ ${msg}`);
      await alertOncePerCooldown(`schema:${label}`, 'Quest Source Schema Change', msg, 'critical');
    } else if (ageDays !== null && ageDays >= SOURCE_STALE_DAYS) {
      // Checked per source, never on the merged result: one fresh feed would otherwise
      // mask the other rotting, which is exactly how the mirror went unnoticed for a week.
      const msg = `[${label}] newest quest starts ${newest} (${ageDays.toFixed(1)} days ago) — feed looks frozen, it is still returning ${usable} parseable entries but no new quests`;
      console.error(`❌ ${msg}`);
      await alertOncePerCooldown(`stale:${label}`, 'Quest Source Stale', msg, 'critical');
    }
    return data;
  } catch (e) {
    console.warn(`⚠️  [${label}] Failed: ${e.message}`);
    return [];
  }
}

// Fetches every source and merges them by quest id: discordquest.com wins, the GitHub mirrors
// fill gaps. Also used by index.js (quiet: no logs/alerts, the scraper process already reports).
async function fetchMergedQuests({ quiet = false } = {}) {
  const [apiQuests, githubQuests1, githubQuests2] = await Promise.all([
    fetchFromSource(QUESTS_API_URL, 'discordquest.com', { quiet }),
    fetchFromSource(QUESTS_JSON_URL, 'github', { quiet }),
    fetchFromSource(QUESTS_JSON_URL_2, 'github-lucifer', { quiet }),
  ]);
  const githubQuests = [...githubQuests1, ...githubQuests2];

  const seen = new Map();
  for (const q of apiQuests) {
    if (q.id) seen.set(String(q.id), q);
  }
  for (const q of githubQuests) {
    if (q.id && !seen.has(String(q.id))) seen.set(String(q.id), q);
  }
  // Third-party feeds are untrusted: ids feed file paths (gif cache), so only real Discord snowflakes pass.
  const allQuests = [...seen.values()].filter(q => /^\d{17,20}$/.test(String(q.id)));
  return { allQuests, apiQuests, githubQuests };
}

async function fetchQuests() {
  console.log('🔍 Fetching quests from all sources...');
  try {
    const { allQuests, apiQuests, githubQuests } = await fetchMergedQuests();

    if (allQuests.length === 0) {
      throw new Error('All sources returned no data');
    }

    console.log(`📊 ${allQuests.length} total unique quests (${apiQuests.length} from API, ${githubQuests.length} from GitHub)`);

    const activeQuests = await parseActiveQuests(allQuests);
    // Quest text ends up in message content of 500+ guilds: neutralise mass/user/role mentions from feed data.
    const defang = v => typeof v === 'string' ? v.replace(/@/g, '@\u200b') : v;
    for (const q of activeQuests) {
      for (const [k, v] of Object.entries(q)) {
        if (k === 'id' || k === 'allIds' || /url|image|logo/i.test(k)) continue;
        if (typeof v === 'string') q[k] = defang(v);
        else if (Array.isArray(v)) q[k] = v.map(x => (x && typeof x === 'object') ? Object.fromEntries(Object.entries(x).map(([a, b]) => [a, defang(b)])) : defang(x));
      }
    }
    console.log(`✅ ${activeQuests.length} currently active quest(s)`);

    if (activeQuests.length === 0) {
      console.log('⚠️  No active quests found');
      return;
    }

    const newCount = activeQuests.filter(q => q.isNew).length;
    if (newCount > 0) {
      console.log(`\n✨ ${newCount} new quest(s) detected!`);
      for (const q of activeQuests.filter(q => q.isNew)) {
        console.log(`  📌 ${q.name} (${q.game})`);
        console.log(`     Reward: ${q.reward}`);
        console.log(`     Tasks:  ${q.tasks.join(' / ') || 'Unknown'}`);
        console.log(`     Expires: ${new Date(q.expiresAt).toLocaleDateString()}`);
      }
    } else {
      console.log(`✓ No new quests (${activeQuests.length} active)`);
    }

    const sent = await sendQuestsToBot(activeQuests);

    // Only mark as notified AFTER a confirmed successful send to bot -- sendQuestsToBot
    // used to swallow its own failures and this ran unconditionally anyway, so any quest
    // whose webhook delivery failed (bot not up yet, crash mid-send, ...) got permanently
    // blacklisted here without ever actually reaching the bot. 2026-10-19, user-reported
    // (EA SPORTS FC 27 / Clayface / Mosquito Bowl / Friends from Afar never posted).
    if (sent) {
      for (const q of activeQuests) {
        notifiedQuestIds.add(String(q.id));
        for (const id of (q.allIds || [])) notifiedQuestIds.add(String(id));
      }
      saveNotifiedQuestIds(notifiedQuestIds);
      saveLastScanTime();
    } else if (newCount > 0) {
      console.warn(`⚠️  Send failed -- ${newCount} new quest(s) will be retried next scan instead of being marked notified`);
    }

  } catch (error) {
    console.error('❌ Error fetching quests:', error.message);
    await sendErrorAlert('Quest Fetch Error', `Failed to fetch quest data:\n\`${error.message}\``, 'warning');
  }
}

async function start() {
  console.log('🚀 Discord Quest Scraper Started (dual-source mode)');
  console.log(`🔗 Primary: ${QUESTS_API_URL}`);
  console.log(`🔗 Fallbacks: ${QUESTS_JSON_URL}, ${QUESTS_JSON_URL_2}`);
  console.log(`🔗 Bot webhook: ${WEBHOOK_URL}`);
  console.log(`⏱️  Scanning every ${SCAN_INTERVAL / 1000}s`);
  console.log('---');

  const lastScanTime = loadLastScanTime();
  const timeSinceLastScan = Date.now() - lastScanTime;

  if (lastScanTime === 0) {
    console.log('📌 First startup - performing initial scan...');
    await fetchQuests();
  } else if (timeSinceLastScan >= SCAN_INTERVAL) {
    console.log(`⏳ ${Math.round(timeSinceLastScan / 1000)}s since last scan - performing scan...`);
    await fetchQuests();
  } else {
    const waitTime = Math.round((SCAN_INTERVAL - timeSinceLastScan) / 1000);
    console.log(`⏳ Last scan was ${Math.round(timeSinceLastScan / 1000)}s ago - waiting ${waitTime}s`);
    // Scan when the remaining wait is over, then keep the regular cadence (restarts used to push the scan a full interval out).
    setTimeout(() => { fetchQuests(); setInterval(fetchQuests, SCAN_INTERVAL); }, waitTime * 1000);
    return;
  }

  setInterval(fetchQuests, SCAN_INTERVAL);
}

module.exports = { fetchMergedQuests, getQuestConfig };

// index.js requires this file for fetchMergedQuests; only run the scraper when started directly.
if (require.main === module) {
  process.on('SIGINT', () => {
    console.log('\n🛑 Shutting down...');
    process.exit(0);
  });

  start();
}
