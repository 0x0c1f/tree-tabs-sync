// ==UserScript==
// @name           Tree Tabs Sync
// @description    Syncs Zen Tree Tabs trees between computers through Zen Sync, matching tabs by URL.
// @include        main
// ==/UserScript==

/*
 * Zen Tree Tabs keeps each tab's parent in local session data, keyed by the
 * parent tab's DOM id, which differs on every computer. This mod mirrors the
 * tree into a pref keyed by URL ("child URL -> parent URL"), and tells Firefox
 * Sync to sync that pref. When the pref arrives from another computer, links
 * are rebuilt here for tabs whose URLs are open on this computer too.
 *
 * Only links changed on this computer are written; an unnest is written as an
 * empty parent ("") so other computers unnest the tab too. Data for URLs not
 * open here is kept so the other computer's tree survives a round trip.
 */
(() => {
  "use strict";

  const LOG = "[Tree Tabs Sync]";
  const PREF = "zen-tree-tabs-sync.tree";
  const SYNC_PREF = `services.sync.prefs.sync.${PREF}`;
  const MAX_LINKS = 300; // keeps the synced pref small
  const WRITE_DELAY = 1500;

  // ---- URL helpers ----

  function normalize(spec) {
    if (!spec || !/^https?:/.test(spec)) return "";
    return spec.replace(/#.*$/, "");
  }

  // URL of a tab, including unloaded (pending) tabs whose browser is about:blank.
  function urlOf(tab) {
    let spec = tab.linkedBrowser?.currentURI?.spec || "";
    if (!/^https?:/.test(spec)) {
      try {
        const state = JSON.parse(SessionStore.getTabState(tab));
        const entry = state.entries?.[(state.index || state.entries.length) - 1];
        spec = entry?.url || spec;
      } catch {}
    }
    return normalize(spec);
  }

  function tabsByUrl() {
    const map = new Map();
    for (const tab of gBrowser.tabs) {
      if (tab.closing) continue;
      const url = urlOf(tab);
      if (url && !map.has(url)) map.set(url, tab);
    }
    return map;
  }

  // ---- Synced data ----

  function readData() {
    try {
      const data = JSON.parse(Services.prefs.getStringPref(PREF, "{}"));
      return {
        links: data.links && typeof data.links === "object" ? data.links : {},
        collapsed: Array.isArray(data.collapsed) ? data.collapsed : [],
      };
    } catch {
      return { links: {}, collapsed: [] };
    }
  }

  let lastWritten = null;

  function writeData(data) {
    const entries = Object.entries(data.links).slice(-MAX_LINKS);
    const value = JSON.stringify({
      links: Object.fromEntries(entries),
      collapsed: [...new Set(data.collapsed)].slice(-MAX_LINKS),
    });
    if (value === Services.prefs.getStringPref(PREF, "")) return;
    lastWritten = value;
    Services.prefs.setStringPref(PREF, value);
  }

  // ---- Local tree -> pref ----

  function stateOf(tab) {
    try {
      const raw = window.gZenTreeTabs?.stateOf(tab);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  // Parent URL of a tab in the local tree, or "" when it is top-level.
  function localParentUrl(tab, byId) {
    const id = stateOf(tab).parent;
    const parent = id && byId.get(id);
    const url = parent ? urlOf(parent) : "";
    return url && url !== urlOf(tab) ? url : "";
  }

  // url -> parent URL ("" = top-level) as of the last save or apply on this
  // computer. A tab whose parent differs from this was changed here, so only
  // those are written; tabs nobody touched here never overwrite another
  // computer's links.
  const known = new Map();

  // At startup, after applying synced links. Local links the synced data has
  // never seen are left out, so the next save uploads them.
  function snapshotKnown() {
    const { links } = readData();
    const byId = new Map(gBrowser.tabs.filter((t) => t.id).map((t) => [t.id, t]));
    for (const [url, tab] of tabsByUrl()) {
      const parentUrl = localParentUrl(tab, byId);
      if (parentUrl && !Object.hasOwn(links, url)) continue;
      known.set(url, parentUrl);
    }
  }

  function collectLocal() {
    const data = readData();
    const open = tabsByUrl();
    const byId = new Map(gBrowser.tabs.filter((t) => t.id).map((t) => [t.id, t]));

    for (const [url, tab] of open) {
      const parentUrl = localParentUrl(tab, byId);
      if (!known.has(url)) {
        // Newly seen tab: only a real link counts as a change.
        known.set(url, parentUrl);
        if (!parentUrl) continue;
      } else if (known.get(url) === parentUrl) {
        continue;
      }
      known.set(url, parentUrl);
      // Re-insert so recently changed links survive the MAX_LINKS cut.
      // "" records an unnest, so other computers unnest the tab too.
      delete data.links[url];
      data.links[url] = parentUrl;
    }

    data.collapsed = data.collapsed.filter((url) => !open.has(url));
    for (const [url, tab] of open) {
      if (stateOf(tab).collapsed) data.collapsed.push(url);
    }
    writeData(data);
  }

  // Saves local changes, then applies synced links to tabs that were not open
  // (or not loaded) when the links arrived, e.g. tabs that Zen Sync brings in
  // after the pref. Saving first keeps a fresh local edit from being reverted.
  let syncTimer = null;
  function scheduleSync() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      try {
        collectLocal();
        applyRemote();
      } catch (e) {
        console.error(LOG, "failed to sync tree", e);
      }
    }, WRITE_DELAY);
  }

  // ---- Pref -> local tree ----

  function ensureId(tab) {
    if (!tab.id) tab.id = `ztt-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
    return tab.id;
  }

  function applyRemote() {
    const ztt = window.gZenTreeTabs;
    if (!ztt?.receiveState) return;
    const data = readData();
    const open = tabsByUrl();
    const collapsed = new Set(data.collapsed);

    for (const [url, tab] of open) {
      const current = stateOf(tab);
      let wantParent = current.parent || null;
      if (Object.hasOwn(data.links, url)) {
        const parentUrl = data.links[url];
        const parent = parentUrl && open.get(parentUrl);
        if (parentUrl === "") {
          wantParent = null; // unnested on another computer
          known.set(url, "");
        } else if (parent && parent !== tab) {
          wantParent = ensureId(parent);
          known.set(url, parentUrl);
        }
      }
      const wantCollapsed = collapsed.has(url) || !!current.collapsed;
      if (wantParent === (current.parent || null) && wantCollapsed === !!current.collapsed) continue;
      const value =
        wantParent || wantCollapsed
          ? JSON.stringify({ parent: wantParent, collapsed: wantCollapsed })
          : "";
      try {
        ztt.receiveState(tab, value);
      } catch (e) {
        console.error(LOG, "failed to apply link", url, e);
      }
    }
  }

  const prefObserver = {
    observe() {
      // Ignore our own writes; only react to data that came from Sync.
      if (Services.prefs.getStringPref(PREF, "") === lastWritten) return;
      applyRemote();
    },
  };

  // ---- Startup ----

  function init() {
    // Ask Firefox Sync to carry the tree pref between computers.
    Services.prefs.setBoolPref(SYNC_PREF, true);

    if (!window.gZenTreeTabs) {
      console.warn(LOG, "Zen Tree Tabs is not running; nothing to sync.");
      return;
    }

    new MutationObserver(scheduleSync).observe(gBrowser.tabContainer, {
      subtree: true,
      attributes: true,
      attributeFilter: ["ztt-parent", "ztt-collapsed"],
    });
    for (const type of ["TabOpen", "TabClose", "SSTabRestored"]) {
      gBrowser.tabContainer.addEventListener(type, scheduleSync);
    }
    gBrowser.addTabsProgressListener({
      onLocationChange(browser, webProgress) {
        if (webProgress.isTopLevel) scheduleSync();
      },
    });

    Services.prefs.addObserver(PREF, prefObserver);
    window.addEventListener("unload", () => Services.prefs.removeObserver(PREF, prefObserver));

    // Pull in what other computers saved, then publish this computer's tree.
    applyRemote();
    snapshotKnown();
    scheduleSync();
  }

  // Zen Tree Tabs starts after Zen's own startup; wait for it.
  async function start() {
    await window.gZenStartup?.promiseInitialized;
    for (let i = 0; i < 50 && !window.gZenTreeTabs; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    init();
  }

  start().catch((e) => console.error(LOG, "failed to start", e));
})();
