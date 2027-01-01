//! Tab registry, workspace-scoped authorization, navigation state and close notifications.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

use ait_wire::types::browser::result::{BrowserError, BrowserErrorCode, TabInfo};
use ait_wire::types::browser::{BrowserId, MAX_LISTED_TABS};
use tokio::sync::watch;

use crate::AutomationTab;

struct TabEntry {
    info: AutomationTab,
    loading: bool,
    nav_url: Option<String>,
    nav_events: watch::Sender<u64>,
    closed: watch::Sender<bool>,
}

/// Snapshot of a tab's live signals for awaiting navigation or close.
pub(super) struct TabWatch {
    pub(super) nav: watch::Receiver<u64>,
    pub(super) closed: watch::Receiver<bool>,
}

/// Tracks every open tab reported by the UI and signals navigation and closure.
#[derive(Default)]
pub(super) struct TabRegistry {
    tabs: RefCell<HashMap<String, TabEntry>>,
    order: RefCell<Vec<String>>,
}

impl TabRegistry {
    /// Replaces the known tab list; returns the ids of tabs that were removed.
    pub(super) fn set_tabs(&self, incoming: Vec<AutomationTab>) -> Vec<String> {
        let mut tabs = self.tabs.borrow_mut();
        let next_ids: HashSet<String> = incoming.iter().map(|tab| tab.browser_id.clone()).collect();
        let mut removed = Vec::new();
        tabs.retain(|id, entry| {
            if next_ids.contains(id) {
                true
            } else {
                entry.closed.send_replace(true);
                removed.push(id.clone());
                false
            }
        });
        let mut order = Vec::with_capacity(incoming.len());
        for tab in incoming {
            order.push(tab.browser_id.clone());
            if let Some(existing) = tabs.get_mut(&tab.browser_id) {
                let changed = existing.info.url != tab.url || existing.loading != tab.loading;
                existing.loading = tab.loading;
                if existing.info.url != tab.url {
                    existing.nav_url = None;
                }
                existing.info = tab;
                if changed {
                    let next = *existing.nav_events.borrow() + 1;
                    existing.nav_events.send_replace(next);
                }
            } else {
                let loading = tab.loading;
                tabs.insert(
                    tab.browser_id.clone(),
                    TabEntry {
                        info: tab,
                        loading,
                        nav_url: None,
                        nav_events: watch::Sender::new(0),
                        closed: watch::Sender::new(false),
                    },
                );
            }
        }
        *self.order.borrow_mut() = order;
        removed
    }

    /// Records a navigation start/end notification from `WebView.onNavigationStateChange`.
    pub(super) fn navigated(&self, browser_id: &str, url: &str, loading: bool) {
        let mut tabs = self.tabs.borrow_mut();
        if let Some(entry) = tabs.get_mut(browser_id) {
            entry.loading = loading;
            if !url.is_empty() {
                entry.nav_url = Some(url.to_owned());
            }
            let next = *entry.nav_events.borrow() + 1;
            entry.nav_events.send_replace(next);
        }
    }

    /// Checks that `browser_id` exists and belongs to `workspace_id` when scoped.
    pub(super) fn check_access(
        &self,
        browser_id: &str,
        workspace_id: Option<&str>,
    ) -> Result<AutomationTab, BrowserError> {
        let tabs = self.tabs.borrow();
        let Some(entry) = tabs.get(browser_id) else {
            return Err(BrowserError {
                code: BrowserErrorCode::TabNotFound,
                message: format!("browser tab {browser_id} was not found"),
                retryable: false,
            });
        };
        if let Some(required) = workspace_id
            && entry.info.workspace_id.as_deref() != Some(required)
        {
            return Err(BrowserError {
                code: BrowserErrorCode::Denied,
                message: format!(
                    "browser tab {browser_id} does not belong to workspace {required}"
                ),
                retryable: false,
            });
        }
        Ok(entry.info.clone())
    }

    /// Lists visible tabs for `workspace_id` (all tabs when unscoped), rewriting URLs for display.
    pub(super) fn list(
        &self,
        workspace_id: Option<&str>,
        display: &dyn Fn(&str) -> String,
    ) -> Vec<TabInfo> {
        let tabs = self.tabs.borrow();
        let order = self.order.borrow();
        let mut result = Vec::new();
        for id in order.iter() {
            if result.len() >= MAX_LISTED_TABS {
                break;
            }
            let Some(entry) = tabs.get(id) else {
                continue;
            };
            if let Some(required) = workspace_id
                && entry.info.workspace_id.as_deref() != Some(required)
            {
                continue;
            }
            let Ok(browser_id) = BrowserId::try_from(entry.info.browser_id.clone()) else {
                continue;
            };
            let raw_url = entry.nav_url.as_deref().unwrap_or(&entry.info.url);
            result.push(TabInfo {
                browser_id,
                workspace_id: entry.info.workspace_id.clone(),
                url: display(raw_url),
                title: entry.info.title.clone(),
                is_active: entry.info.active,
                is_loading: entry.loading,
                can_go_back: Some(entry.info.can_go_back),
                can_go_forward: Some(entry.info.can_go_forward),
            });
        }
        result
    }

    /// Returns a tab's current loading state and latest URL.
    pub(super) fn current_nav(&self, browser_id: &str) -> Option<(String, bool)> {
        let tabs = self.tabs.borrow();
        let entry = tabs.get(browser_id)?;
        let url = entry
            .nav_url
            .clone()
            .unwrap_or_else(|| entry.info.url.clone());
        Some((url, entry.loading))
    }

    /// Returns the tab metadata if currently open.
    pub(super) fn get(&self, browser_id: &str) -> Option<AutomationTab> {
        self.tabs
            .borrow()
            .get(browser_id)
            .map(|entry| entry.info.clone())
    }

    /// Subscribes to navigation and closure notifications for `browser_id`.
    pub(super) fn watch(&self, browser_id: &str) -> Option<TabWatch> {
        let tabs = self.tabs.borrow();
        let entry = tabs.get(browser_id)?;
        Some(TabWatch {
            nav: entry.nav_events.subscribe(),
            closed: entry.closed.subscribe(),
        })
    }

    /// Marks every known tab closed when the automation session shuts down.
    pub(super) fn close_all(&self) {
        let tabs = self.tabs.borrow();
        for entry in tabs.values() {
            entry.closed.send_replace(true);
        }
    }
}
