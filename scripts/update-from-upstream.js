#!/usr/bin/env node
/**
 * Automated Upstream Updater for PvZ2: Gardendless iOS
 * 
 * Usage:
 *   node scripts/update-from-upstream.js [releaseHash]
 * 
 * If releaseHash is omitted, it auto-detects the latest release from play.pvzge.com
 * and version info from https://pvzge.com/jsons/gameinfo.json.
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { execSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const WWW_DIR = path.join(ROOT_DIR, 'www');

// Cocos Creator UUID decoder
const ed = "0123456789abcdef".split("");
const id = ["", "", "", ""];
const nd = id.concat(id, "-", id, "-", id, "-", id, "-", id, id, id);
const rd = nd.map((t, e) => ("-" === t ? NaN : e)).filter(Number.isFinite);
const Ge = [];
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=";
for (let i = 0; i < BASE64.length; i++) Ge[BASE64.charCodeAt(i)] = i;

function decodeUuid(t) {
  const e = t.split("@")[0];
  if (22 !== e.length) return t;
  nd[0] = t[0]; nd[1] = t[1];
  for (let i = 2, n = 2; i < 22; i += 2) {
    const r = Ge[t.charCodeAt(i)], s = Ge[t.charCodeAt(i + 1)];
    nd[rd[n++]] = ed[r >> 2];
    nd[rd[n++]] = ed[(3 & r) << 2 | s >> 4];
    nd[rd[n++]] = ed[15 & s];
  }
  return t.replace(e, nd.join(""));
}

function fetchText(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return resolve(fetchText(res.headers.location));
      }
      if (res.statusCode !== 200) {
        return reject(new Error(`HTTP ${res.statusCode} fetching ${url}`));
      }
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
    }).on('error', reject);
  });
}

function downloadBinary(url, destPath) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return resolve(downloadBinary(res.headers.location, destPath));
      }
      if (res.statusCode !== 200) {
        return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      }
      const file = fs.createWriteStream(destPath);
      res.pipe(file);
      file.on('finish', () => file.close(() => resolve()));
    }).on('error', reject);
  });
}

async function runPool(items, concurrency, fn) {
  let index = 0;
  async function worker() {
    while (index < items.length) {
      const i = index++;
      await fn(items[i], i);
    }
  }
  const workers = [];
  for (let i = 0; i < concurrency; i++) workers.push(worker());
  await Promise.all(workers);
}

async function main() {
  console.log('=== PvZ2: Gardendless Upstream Updater ===\n');

  // 1. Determine upstream version and release hash
  console.log('[1/8] Fetching upstream release metadata...');
  let version = '0.16.26';
  let gameInfo = null;
  try {
    const rawInfo = await fetchText('https://pvzge.com/jsons/gameinfo.json');
    gameInfo = JSON.parse(rawInfo);
    version = gameInfo.InsideVersion || gameInfo.Version?.replace(/^v/, '') || version;
    console.log(`  Upstream Game Version: ${version} (${gameInfo.Name || ''})`);
  } catch (e) {
    console.warn('  Warning: Could not fetch gameinfo.json, defaulting to:', version);
  }

  const localArgIdx = process.argv.indexOf('--local');
  const localSrcDir = localArgIdx !== -1 ? path.resolve(process.argv[localArgIdx + 1]) : null;

  let baseUrl = '';
  let rawResourcesConfig, rawAudioManifest, rawMainConfig, rawInternalConfig, rawIndexJs;

  if (localSrcDir) {
    console.log(`  Source Mode: Local directory (${localSrcDir})\n`);
    console.log('[2/8] Reading local upstream configuration files...');
    rawResourcesConfig = fs.readFileSync(path.join(localSrcDir, 'assets/resources/config.json'), 'utf8');
    rawAudioManifest = fs.readFileSync(path.join(localSrcDir, 'audio/manifest.json'), 'utf8');
    rawMainConfig = fs.readFileSync(path.join(localSrcDir, 'assets/main/config.json'), 'utf8');
    rawInternalConfig = fs.readFileSync(path.join(localSrcDir, 'assets/internal/config.json'), 'utf8');
    rawIndexJs = fs.readFileSync(path.join(localSrcDir, 'assets/main/index.js'), 'utf8');
  } else {
    let releaseHash = process.argv[2];
    if (!releaseHash) {
      const homeHtml = await fetchText('https://play.pvzge.com/');
      const baseMatch = homeHtml.match(/<base\s+href="\/releases\/([a-f0-9]+)\/?"/i);
      if (!baseMatch) {
        throw new Error('Could not parse release hash from play.pvzge.com');
      }
      releaseHash = baseMatch[1];
    }
    console.log(`  Target Release Hash: ${releaseHash}`);
    baseUrl = `https://play.pvzge.com/releases/${releaseHash}/`;
    console.log(`  Base URL: ${baseUrl}\n`);

    // 2. Fetch upstream configs
    console.log('[2/8] Fetching upstream configuration files...');
    [rawResourcesConfig, rawAudioManifest, rawMainConfig, rawInternalConfig, rawIndexJs] = await Promise.all([
      fetchText(`${baseUrl}assets/resources/config.json`),
      fetchText(`${baseUrl}audio/manifest.json`),
      fetchText(`${baseUrl}assets/main/config.json`),
      fetchText(`${baseUrl}assets/internal/config.json`),
      fetchText(`${baseUrl}assets/main/index.js`)
    ]);
  }

  const upResourcesConfig = JSON.parse(rawResourcesConfig);
  const upAudioManifest = JSON.parse(rawAudioManifest);
  const upMainConfig = JSON.parse(rawMainConfig);
  const upInternalConfig = JSON.parse(rawInternalConfig);

  // 3. Compare with local files to find missing assets
  console.log('[3/8] Scanning for missing packs, standalone files, and audio...');
  const localImport = path.join(WWW_DIR, 'assets/resources/import');
  const localNative = path.join(WWW_DIR, 'assets/resources/native');
  const localAudio = path.join(WWW_DIR, 'audio');

  const packs = new Set(Object.keys(upResourcesConfig.packs || {}));
  const missingPacks = [];
  for (const p of packs) {
    const pPath = path.join(localImport, p.slice(0, 2), `${p}.json`);
    if (!fs.existsSync(pPath)) {
      missingPacks.push(p);
    }
  }

  const packedIndices = new Set();
  for (const list of Object.values(upResourcesConfig.packs || {})) {
    for (const idx of list) packedIndices.add(idx);
  }

  const missingStandalone = [];
  for (let i = 0; i < (upResourcesConfig.uuids || []).length; i++) {
    if (packedIndices.has(i)) continue;
    const raw = upResourcesConfig.uuids[i];
    if (packs.has(raw)) continue;
    const decoded = decodeUuid(raw);
    const pJson = path.join(localImport, decoded.slice(0, 2), `${decoded}.json`);
    const pCconb = path.join(localImport, decoded.slice(0, 2), `${decoded}.cconb`);
    if (!fs.existsSync(pJson) && !fs.existsSync(pCconb)) {
      missingStandalone.push({ raw, decoded });
    }
  }

  // Audio files
  let localAudioManifest = {};
  try {
    localAudioManifest = JSON.parse(fs.readFileSync(path.join(localAudio, 'manifest.json'), 'utf8'));
  } catch (_) {}

  const missingAudio = [];
  for (const [k, val] of Object.entries(upAudioManifest)) {
    const list = Array.isArray(val) ? val : [val];
    for (const relPath of list) {
      const audioPath = path.join(localAudio, relPath);
      if (!fs.existsSync(audioPath) || !localAudioManifest[k]) {
        missingAudio.push(relPath);
      }
    }
  }

  console.log(`  Missing packs: ${missingPacks.length}`);
  console.log(`  Missing standalone files: ${missingStandalone.length}`);
  console.log(`  Missing / updated audio files: ${missingAudio.length}\n`);

  async function fetchOrCopy(relPath) {
    const dest = path.join(WWW_DIR, relPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (localSrcDir) {
      const src = path.join(localSrcDir, relPath);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, dest);
      } else {
        console.warn(`\n  [Warn] Missing in local source: ${relPath}`);
      }
    } else {
      await downloadBinary(baseUrl + relPath, dest);
    }
  }

  // 4. Download or copy missing assets concurrently
  console.log(localSrcDir ? '[4/8] Copying missing/updated assets from local source...' : '[4/8] Downloading missing assets from upstream CDN...');
  if (missingPacks.length > 0) {
    process.stdout.write(`  Syncing ${missingPacks.length} packs: `);
    await runPool(missingPacks, 6, async (p) => {
      await fetchOrCopy(`assets/resources/import/${p.slice(0, 2)}/${p}.json`);
      process.stdout.write('.');
    });
    console.log(' Done.');
  }

  if (missingStandalone.length > 0) {
    process.stdout.write(`  Syncing ${missingStandalone.length} standalone files: `);
    await runPool(missingStandalone, 6, async (s) => {
      const jsonRel = `assets/resources/import/${s.decoded.slice(0, 2)}/${s.decoded}.json`;
      const cconbRel = `assets/resources/import/${s.decoded.slice(0, 2)}/${s.decoded}.cconb`;
      if (localSrcDir && fs.existsSync(path.join(localSrcDir, cconbRel))) {
        await fetchOrCopy(cconbRel);
      } else {
        await fetchOrCopy(jsonRel);
      }
      process.stdout.write('.');
    });
    console.log(' Done.');
  }

  if (missingAudio.length > 0) {
    process.stdout.write(`  Syncing ${missingAudio.length} audio clips: `);
    await runPool(missingAudio, 6, async (a) => {
      await fetchOrCopy(`audio/${a}`);
      process.stdout.write('.');
    });
    console.log(' Done.');
  }

  if (localSrcDir && fs.existsSync(path.join(localSrcDir, 'assets/resources/native'))) {
    let copiedNative = 0;
    function syncNative(dir) {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const srcPath = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          syncNative(srcPath);
        } else {
          const rel = path.relative(localSrcDir, srcPath);
          const destPath = path.join(WWW_DIR, rel);
          const srcStat = fs.statSync(srcPath);
          const needsCopy = !fs.existsSync(destPath) || fs.statSync(destPath).size !== srcStat.size;
          if (needsCopy) {
            fs.mkdirSync(path.dirname(destPath), { recursive: true });
            fs.copyFileSync(srcPath, destPath);
            copiedNative++;
          }
        }
      }
    }
    syncNative(path.join(localSrcDir, 'assets/resources/native'));
    console.log(`  Synced ${copiedNative} new/updated native assets.`);
  }

  // Save new configs
  fs.writeFileSync(path.join(localAudio, 'manifest.json'), rawAudioManifest, 'utf8');
  fs.writeFileSync(path.join(WWW_DIR, 'assets/resources/config.json'), rawResourcesConfig, 'utf8');
  fs.writeFileSync(path.join(WWW_DIR, 'assets/main/config.json'), rawMainConfig, 'utf8');
  fs.writeFileSync(path.join(WWW_DIR, 'assets/internal/config.json'), rawInternalConfig, 'utf8');
  console.log('  Updated manifest.json and bundle config.jsons.\n');

  // 4b. Extract standalone fallback assets for unpacked prefabs
  console.log('[4b/8] Verifying and generating standalone fallback assets for unpacked prefabs...');
  const activePacks = new Set(Object.keys(upResourcesConfig.packs || {}));
  const activeConfigUuids = new Set(upResourcesConfig.uuids || []);
  const neededMissing = new Map();
  const visitedImportFiles = new Set();

  function scanPrefabDependencies(filePath) {
    if (visitedImportFiles.has(filePath)) return;
    visitedImportFiles.add(filePath);
    if (!fs.existsSync(filePath)) return;
    try {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (Array.isArray(data) && Array.isArray(data[1])) {
        data[1].forEach(u => {
          if (typeof u === 'string') {
            const base = u.split('@')[0];
            if (!activeConfigUuids.has(u) && !activeConfigUuids.has(base)) {
              const fullUuid = decodeUuid(base);
              const sub = fullUuid.slice(0, 2);
              const p = path.join(localImport, sub, `${fullUuid}.json`);
              if (!fs.existsSync(p)) {
                if (!neededMissing.has(base)) {
                  neededMissing.set(base, { short: u, base, fullUuid, diskPath: p });
                }
              }
            }
          }
        });
      }
    } catch (_) {}
  }

  for (const p of activePacks) {
    scanPrefabDependencies(path.join(localImport, p.slice(0, 2), `${p}.json`));
  }
  for (const u of upResourcesConfig.uuids || []) {
    const base = u.split('@')[0];
    const decoded = decodeUuid(base);
    scanPrefabDependencies(path.join(localImport, decoded.slice(0, 2), `${decoded}.json`));
  }

  if (neededMissing.size > 0) {
    console.log(`  Found ${neededMissing.size} missing unpacked assets. Scanning local pack bundles to extract...`);
    let extracted = 0;
    const packCache = new Map();
    for (const [base, info] of neededMissing.entries()) {
      let found = false;
      function searchPacks(dir) {
        if (found) return;
        for (const f of fs.readdirSync(dir)) {
          if (found) return;
          const p = path.join(dir, f);
          const stat = fs.statSync(p);
          if (stat.isDirectory()) {
            searchPacks(p);
          } else if (f.endsWith('.json') && f.length < 20) {
            let pData = packCache.get(p);
            if (!pData) {
              try {
                pData = JSON.parse(fs.readFileSync(p, 'utf8'));
                if (Array.isArray(pData) && Array.isArray(pData[5])) {
                  packCache.set(p, pData);
                }
              } catch (_) {}
            }
            if (pData && Array.isArray(pData[1])) {
              const idx = pData[1].indexOf(base);
              if (idx !== -1 && pData[5][idx]) {
                const standalone = [pData[0], pData[1], pData[2], pData[3], pData[4], ...pData[5][idx]];
                fs.mkdirSync(path.dirname(info.diskPath), { recursive: true });
                fs.writeFileSync(info.diskPath, JSON.stringify(standalone));
                extracted++;
                found = true;
                break;
              }
            }
          }
        }
      }
      searchPacks(localImport);
    }
    console.log(`  Extracted ${extracted} / ${neededMissing.size} standalone fallback assets.\n`);
  } else {
    console.log('  All referenced prefab dependencies are satisfied.\n');
  }

  // 5. Audio compatibility pass (.m4a -> .mp3 in pack JSONs)
  console.log('[5/8] Running audio extension compatibility pass (.m4a -> .mp3)...');
  let filesPatched = 0;
  let totalReplaced = 0;
  function patchM4aDir(dir) {
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      const stat = fs.statSync(p);
      if (stat.isDirectory()) {
        patchM4aDir(p);
      } else if (f.endsWith('.json')) {
        let content = fs.readFileSync(p, 'utf8');
        if (content.includes('.m4a')) {
          const count = (content.match(/\.m4a/g) || []).length;
          content = content.replace(/\.m4a/g, '.mp3');
          fs.writeFileSync(p, content, 'utf8');
          filesPatched++;
          totalReplaced += count;
        }
      }
    }
  }
  patchM4aDir(localImport);
  console.log(`  Patched ${filesPatched} files (total ${totalReplaced} .m4a references changed to .mp3).\n`);

  // 6. Apply iOS adaptations to assets/main/index.js
  console.log('[6/8] Applying iOS engine adaptations to assets/main/index.js...');
  let patchedJs = rawIndexJs;

  // A. Splash scene SFX loading error guard (prevents startup freeze)
  const splashTarget = 'b.load("resouce_prefabs/SoundsRP",w,(function(t,n){n?e(n):r(t)}))';
  const splashReplacement = 'b.load("resouce_prefabs/SoundsRP",w,(function(t,n){n?e(n):(console.warn("[Loading] Warning:",t),e(null))}))';
  if (patchedJs.includes(splashTarget)) {
    patchedJs = patchedJs.replace(splashTarget, splashReplacement);
    console.log('  [+] Applied splashScene loadSFXs error guard.');
  } else {
    console.warn('  [-] splashScene loadSFXs target not found.');
  }

  // B. Auto-Collect in dropping.ts
  const dropTarget1 = 'b.AutoCollectList.includes(this.DroppingType)&&this.collect()';
  const dropReplacement1 = '((window.__autoCollectEnabled!==false&&this.collect()),b.AutoCollectList.includes(this.DroppingType))&&this.collect()';
  if (patchedJs.includes(dropTarget1)) {
    patchedJs = patchedJs.replace(dropTarget1, dropReplacement1);
    console.log('  [+] Applied Auto-Collect to dropping.ts.');
  }

  // C. Auto-Collect list in levelController.ts
  const levelTarget = '{key:"AutoCollectList",get:function(){return this.component?this.component.AutoCollectList:[]}}';
  const levelReplacement = '{key:"AutoCollectList",get:function(){return window.__autoCollectEnabled!==false?(this.component&&this.component.AutoCollectList&&this.component.AutoCollectList.length?this.component.AutoCollectList:["sun","coin","gem","sprout","ticket","plantfood"]):(this.component?this.component.AutoCollectList:[])}}';
  if (patchedJs.includes(levelTarget)) {
    patchedJs = patchedJs.replace(levelTarget, levelReplacement);
    console.log('  [+] Applied universal AutoCollectList to levelController.ts.');
  }

  // D. Auto Fast-Forward in UI.ts
  const uiTarget = 'this.s2xButton.node.on(h.EventType.MOUSE_DOWN,(function(e){t.paused||t.speedUp()}))';
  const uiReplacement = 'this.s2xButton.node.on(h.EventType.MOUSE_DOWN,(function(e){t.paused||t.speedUp()})),window.__autoFastForwardEnabled!==false&&1==Wt&&this.speedUp(!1)';
  if (patchedJs.includes(uiTarget)) {
    patchedJs = patchedJs.replace(uiTarget, uiReplacement);
    console.log('  [+] Applied Auto Fast-Forward to UI.ts.');
  }

  // E. Plant crash guards for ThreePeater, FirePeashooter, ElectricPeashooter, ColdSnapDragon
  // ThreePeater UpperLane / LowerLane null check
  const threepeaterTarget = 'this.inLane.zombiePool().concat(this.inLane.UpperLane.zombiePool(),this.inLane.LowerLane.zombiePool())';
  const threepeaterReplacement = '(this.inLane.zombiePool()).concat((this.inLane.UpperLane&&this.inLane.UpperLane.zombiePool)?this.inLane.UpperLane.zombiePool():[],(this.inLane.LowerLane&&this.inLane.LowerLane.zombiePool)?this.inLane.LowerLane.zombiePool():[])';
  if (patchedJs.includes(threepeaterTarget)) {
    patchedJs = patchedJs.replace(threepeaterTarget, threepeaterReplacement);
    console.log('  [+] Applied lane row bounds check to ThreePeater.');
  }

  // ElectricPeashooter UpperLane / LowerLane null check
  const electricTarget = 'this.inLane.UpperLane.zombiePool().concat(this.inLane.LowerLane.zombiePool())';
  const electricReplacement = '((this.inLane&&this.inLane.UpperLane&&this.inLane.UpperLane.zombiePool)?this.inLane.UpperLane.zombiePool():[]).concat((this.inLane&&this.inLane.LowerLane&&this.inLane.LowerLane.zombiePool)?this.inLane.LowerLane.zombiePool():[])';
  if (patchedJs.includes(electricTarget)) {
    patchedJs = patchedJs.replace(electricTarget, electricReplacement);
    console.log('  [+] Applied lane row bounds check to ElectricPeashooter.');
  }

  // FirePeashooter tntPool null check
  const fireTarget = 'this.inLane.tntPool().concat(this.inLane.UpperLane.tntPool(),this.inLane.LowerLane.tntPool())';
  const fireReplacement = '(this.inLane&&this.inLane.tntPool?this.inLane.tntPool():[]).concat((this.inLane&&this.inLane.UpperLane&&this.inLane.UpperLane.tntPool)?this.inLane.UpperLane.tntPool():[],(this.inLane&&this.inLane.LowerLane&&this.inLane.LowerLane.tntPool)?this.inLane.LowerLane.tntPool():[])';
  if (patchedJs.includes(fireTarget)) {
    patchedJs = patchedJs.replace(fireTarget, fireReplacement);
    console.log('  [+] Applied lane row bounds check to FirePeashooter.');
  }

  // ColdSnapDragon iceTiles null check
  const coldTarget = 'this.inLane.iceTiles.some((function(n){var t;return!n.lnc||(null==(t=n.lnc)?void 0:t.cIndex)>o.cIndex}))';
  const coldReplacement = 'Boolean(this.inLane&&Array.isArray(this.inLane.iceTiles)&&this.inLane.iceTiles.some((function(n){var t;return n&&(!n.lnc||(null==(t=n.lnc)?void 0:t.cIndex)>o.cIndex)})))';
  if (patchedJs.includes(coldTarget)) {
    patchedJs = patchedJs.replace(coldTarget, coldReplacement);
    console.log('  [+] Applied iceTiles safe check to ColdSnapDragon.');
  }

  // F. Universal Lane boundary fallback (UpperLane / LowerLane on top and bottom rows)
  const tUpper = '{key:"UpperLane",get:function(){return this._UpperLane||(this._UpperLane=g.getLane(this.LaneIndex-1)),this._UpperLane}}';
  const rUpper = '{key:"UpperLane",get:function(){return this._UpperLane||(this._UpperLane=g.getLane(this.LaneIndex-1))||window.__dummyLane}}';
  if (patchedJs.includes(tUpper)) {
    patchedJs = patchedJs.replace(tUpper, rUpper);
    console.log('  [+] Applied UpperLane dummyLane fallback.');
  }

  const tLower = '{key:"LowerLane",get:function(){return this._LowerLane||(this._LowerLane=g.getLane(this.LaneIndex+1)),this._LowerLane}}';
  const rLower = '{key:"LowerLane",get:function(){return this._LowerLane||(this._LowerLane=g.getLane(this.LaneIndex+1))||window.__dummyLane}}';
  if (patchedJs.includes(tLower)) {
    patchedJs = patchedJs.replace(tLower, rLower);
    console.log('  [+] Applied LowerLane dummyLane fallback.');
  }

  const tSquare = 'return-1==e?this.component.laneThere:e==n.LaneCount?this.component.laneHere:e>=0&&e<=n.MaxLaneIndex?this.component.lanesInLawn[e]:this.component.laneAbstract';
  const rSquare = 'return (-1==e?this.component.laneThere:e==n.LaneCount?this.component.laneHere:e>=0&&e<=n.MaxLaneIndex?this.component.lanesInLawn[e]:this.component.laneAbstract)||window.__dummyLane';
  if (patchedJs.includes(tSquare)) {
    patchedJs = patchedJs.replace(tSquare, rSquare);
    console.log('  [+] Applied Square.getLane dummyLane fallback.');
  }

  fs.writeFileSync(path.join(WWW_DIR, 'assets/main/index.js'), patchedJs, 'utf8');
  console.log('  Saved updated and patched assets/main/index.js.\n');

  // 7. Update version numbers across files
  console.log('[7/8] Bumping version numbers...');
  const buildNum = parseInt(version.replace(/\./g, '')) || 1626;

  // package.json
  const pkgPath = path.join(ROOT_DIR, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  pkg.version = version;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
  console.log(`  Updated package.json -> ${version}`);

  // Info.plist
  const plistPath = path.join(ROOT_DIR, 'ios/App/App/Info.plist');
  if (fs.existsSync(plistPath)) {
    let plist = fs.readFileSync(plistPath, 'utf8');
    plist = plist.replace(/<key>CFBundleShortVersionString<\/key>\s*<string>[^<]+<\/string>/, `<key>CFBundleShortVersionString<\/key>\n\t<string>${version}<\/string>`);
    plist = plist.replace(/<key>CFBundleVersion<\/key>\s*<string>[^<]+<\/string>/, `<key>CFBundleVersion<\/key>\n\t<string>${buildNum}<\/string>`);
    fs.writeFileSync(plistPath, plist, 'utf8');
    console.log(`  Updated Info.plist -> ${version} (${buildNum})`);
  }

  // index.html title
  const htmlPath = path.join(WWW_DIR, 'index.html');
  if (fs.existsSync(htmlPath)) {
    let html = fs.readFileSync(htmlPath, 'utf8');
    html = html.replace(/<title>PvZ2 Gardendless Online \| [^<]+<\/title>/, `<title>PvZ2 Gardendless Online | ${version}</title>`);
    fs.writeFileSync(htmlPath, html, 'utf8');
    console.log(`  Updated index.html title -> ${version}`);
  }

  // tmpPatch.js version string
  const tmpPatchPath = path.join(WWW_DIR, 'tmpPatch.js');
  if (fs.existsSync(tmpPatchPath)) {
    let tmpPatch = fs.readFileSync(tmpPatchPath, 'utf8');
    tmpPatch = tmpPatch.replace(/Version:\s*"v[^"]+"/, `Version: "v${version}"`);
    tmpPatch = tmpPatch.replace(/InsideVersion:\s*"[^"]+"/, `InsideVersion: "${version}"`);
    fs.writeFileSync(tmpPatchPath, tmpPatch, 'utf8');
    console.log(`  Updated tmpPatch.js version -> ${version}`);
  }

  // 8. Capacitor sync
  console.log('\n[8/8] Syncing Capacitor iOS project...');
  execSync('npx cap sync ios', { cwd: ROOT_DIR, stdio: 'inherit' });

  console.log('\n======================================================');
  console.log(` Upstream upgrade to v${version} completed successfully!`);
  console.log(' Next step: run ./scripts/build-and-package.sh to build IPA.');
  console.log('======================================================\n');
}

main().catch(err => {
  console.error('\nUpdate failed with error:', err);
  process.exit(1);
});
