# Tree Tabs Sync

Companion mod for [Zen Tree Tabs](https://github.com/Ludonope/zen-tree-tabs). Syncs your tab trees between computers.

## How it works

- Saves the tree as "child URL -> parent URL" in the pref `zen-tree-tabs-sync.tree`.
- Sets `services.sync.prefs.sync.zen-tree-tabs-sync.tree` so Firefox/Zen Sync carries that pref.
- When the pref arrives from another computer, rebuilds the links for tabs whose URLs are open on both.

## Requirements

- Zen Tree Tabs installed and running on every computer.
- Signed in to Zen Sync, with **Settings** (preferences) syncing turned on.
- The same tabs (same URLs) open on each computer, e.g. via synced Spaces or pinned tabs.

## Limits

- Nesting, moving and unnesting all sync. Closing a tab does not unnest it elsewhere.
- If the same tab is changed on both computers before they sync, the last one saved wins.
- If two tabs share a URL, only the first is matched.
- Keeps at most 300 links.
