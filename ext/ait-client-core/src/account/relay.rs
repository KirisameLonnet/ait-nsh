//! The hosts the Hub reaches, as connections of the core's hosts.

use std::rc::{Rc, Weak};
use std::time::Duration;

use ait_wire::hub::directory::HostState;
use ait_wire::hub::{HubLane, SessionKind};

use super::runtime::{AccountRuntime, signed_out};
use super::service::AccountTickets;
use crate::HostShare;
use crate::bridge::LocalFuture;
use crate::core::runtime::RelayHost;
use crate::host::route::Route;
use crate::hub::{Deadline, HubShare, HubSocket, Link, LinkOptions};
use crate::net::transport::Socket;
use crate::net::{ConnectMode, DaemonConnection, SocketDialer};
use crate::{CoreError, time};

/// A dial waits this long for the link.
const LINK_WAIT: Duration = Duration::from_secs(5);
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);
/// A bulk link without downloads for this long is closed.
const BULK_IDLE: Duration = Duration::from_secs(60);
/// After a bulk link fails to connect, downloads use the main link for this long.
const BULK_RETRY: Duration = Duration::from_secs(60);

/// Follows the links of one session.
pub(crate) async fn watch(account: Weak<AccountRuntime>, generation: u64) {
    loop {
        let Some(account) = account.upgrade() else {
            return;
        };
        if account.generation() != generation {
            return;
        }
        let version = account.link_changed.version();
        account.reconcile();
        account.publish();
        let changed = account.link_changed.clone();
        drop(account);
        changed.after(version).await;
    }
}

/// Waits until the link is ready.
async fn ready(account: &AccountRuntime, link: &Link, timeout: Duration) -> bool {
    let until = Deadline::after(timeout);
    while !link.ready() {
        if until.passed() || link.phase() == crate::hub::LinkPhase::Stopped {
            return false;
        }
        let version = account.link_changed.version();
        // Either way the loop looks again.
        let _ = time::timeout(until.left(), account.link_changed.after(version)).await;
    }
    true
}

/// What the account says a share is; the role waits for a handshake.
fn announced(share: &HubShare) -> HostShare {
    HostShare {
        resource_kind: share.resource_kind.clone(),
        resource_key: share.resource_key.clone(),
        display_name: share
            .display_name
            .clone()
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| share.host_name.clone()),
        role: None,
        can_send_message: false,
        allows: Vec::new(),
    }
}

impl AccountRuntime {
    /// Makes the core's relay connections match what the link reports.
    fn reconcile(self: &Rc<Self>) {
        let Some(core) = self.core.upgrade() else {
            return;
        };
        let Some(link) = self.link() else { return };
        // While a link is being renewed, the last hosts stay.
        let Some(hosts) = link.hosts() else {
            self.state.borrow_mut().link_ready = false;
            return;
        };
        if let Some(shares) = link.shares() {
            self.state.borrow_mut().shares = shares;
        }
        let (own, mut shares) = {
            let state = self.state.borrow();
            (state.node.clone(), state.shares.clone())
        };
        let own_node = own.as_ref().map(|node| node.node_id.as_str());
        let own_host = own.as_ref().and_then(|node| node.host_id.as_deref());
        let mut desired = Vec::new();
        // Hosts of the account that cannot be reached now: they stay listed, without the relay.
        let mut offline = Vec::new();
        for host in &hosts {
            if Some(host.host_id.as_str()) == own_host || host.node_id.as_deref() == own_node {
                continue;
            }
            if host.state == HostState::Offline {
                if let Some(server_id) = &host.server_id {
                    offline.push((server_id.clone(), host.name.clone()));
                }
                continue;
            }
            if let (Some(server_id), Some(node_id)) = (&host.server_id, &host.node_id) {
                desired.push(RelayHost {
                    server_id: server_id.clone(),
                    label: host.name.clone(),
                    route: Route::AccountRelay {
                        host_id: host.host_id.clone(),
                        node_id: node_id.clone(),
                        share: None,
                    },
                    share: None,
                });
            }
        }
        // A share of the whole host comes before one of a part of it.
        shares.sort_by_key(|share| (share.resource_kind != "node", share.share_id.clone()));
        let mut taken: Vec<String> = hosts.iter().filter_map(|h| h.node_id.clone()).collect();
        for share in shares {
            if Some(share.node_id.as_str()) == own_node || taken.contains(&share.node_id) {
                continue;
            }
            taken.push(share.node_id.clone());
            let server = self
                .state
                .borrow()
                .share_servers
                .get(&share.share_id)
                .cloned();
            let grant = announced(&share);
            match server {
                Some(server_id) => desired.push(RelayHost {
                    server_id,
                    label: share.host_name.clone(),
                    route: Route::AccountRelay {
                        host_id: share.host_id,
                        node_id: share.node_id,
                        share: Some(share.share_id),
                    },
                    share: Some(grant),
                }),
                None => self.identify(share),
            }
        }
        let became_ready = {
            let mut state = self.state.borrow_mut();
            state.relay_hosts = desired
                .iter()
                .filter_map(|host| match &host.route {
                    Route::AccountRelay { host_id, .. } => {
                        Some((host.server_id.clone(), host_id.clone()))
                    }
                    _ => None,
                })
                .collect();
            let ready = link.ready();
            let became = ready && !state.link_ready;
            state.link_ready = ready;
            became
        };
        let servers: Vec<String> = desired.iter().map(|host| host.server_id.clone()).collect();
        core.apply_relays(desired, offline);
        if became_ready {
            for server in servers {
                if let Ok(host) = core.host(&server)
                    && host.status() != crate::HostStatus::Online
                {
                    host.retry();
                }
            }
        }
    }

    /// Learns which daemon is behind a share: a share names none.
    fn identify(self: &Rc<Self>, share: HubShare) {
        if !self
            .state
            .borrow_mut()
            .probing
            .insert(share.share_id.clone())
        {
            return;
        }
        let account = self.clone();
        let generation = self.generation();
        time::spawn_local(async move {
            let Some(core) = account.core.upgrade() else {
                return;
            };
            let dialer = account.relay_dialer(&share.node_id, Some(&share.share_id));
            let connected = time::timeout(
                PROBE_TIMEOUT,
                DaemonConnection::connect(
                    dialer.as_ref(),
                    core.client_id(),
                    ConnectMode::Auto {
                        prefer_split: false,
                    },
                ),
            )
            .await;
            if account.generation() != generation {
                return;
            }
            // A failed probe is tried again at the link's next change.
            if let Ok(Ok(conn)) = connected {
                let server = conn.server_info().server_id;
                conn.close("identified");
                let mut state = account.state.borrow_mut();
                state.probing.remove(&share.share_id);
                state.share_servers.insert(share.share_id, server);
                drop(state);
                account.link_changed.notify();
            } else {
                account.state.borrow_mut().probing.remove(&share.share_id);
            }
        });
    }

    /// The dialer of a relay connection.
    pub(crate) fn relay_dialer(
        self: &Rc<Self>,
        node_id: &str,
        share: Option<&str>,
    ) -> Rc<dyn SocketDialer> {
        Rc::new(RelayDialer {
            account: Rc::downgrade(self),
            node_id: node_id.to_owned(),
            share: share.map(str::to_owned),
        })
    }

    /// Opens a download as a Hub session, on the bulk link so its data never queues ahead of
    /// RPC answers; on the main link while no bulk link can connect.
    #[cfg_attr(
        not(test),
        expect(dead_code, reason = "no call of the TSX contract downloads by token")
    )]
    pub(crate) async fn open_download(
        self: &Rc<Self>,
        host_id: &str,
        token: &str,
    ) -> Result<HubSocket, CoreError> {
        let link = self.link().ok_or_else(signed_out)?;
        if !ready(self, &link, LINK_WAIT).await {
            return Err(CoreError::offline("The online service is not connected."));
        }
        let host = link
            .hosts()
            .unwrap_or_default()
            .into_iter()
            .find(|host| host.host_id == host_id && host.state == HostState::Online);
        let Some((node_id, host)) = host.and_then(|h| h.node_id.clone().map(|node| (node, h)))
        else {
            return Err(CoreError::offline("The host is offline."));
        };
        if !host.f.iter().any(|feature| feature == "download") {
            return Err(CoreError::unsupported(
                "Update the host to download files through the online service.",
            ));
        }
        let hello = serde_json::json!({ "token": token }).to_string();
        let start = |link: &Link| -> Result<HubSocket, CoreError> {
            let socket = link.open_session(&node_id, None, SessionKind::Download)?;
            socket
                .send(crate::net::transport::Outgoing::Text(hello.clone()))
                .map_err(|_| CoreError::offline("The download could not start."))?;
            Ok(socket)
        };
        // A host another data plane serves is reached through the link the main one opens.
        if host.route().is_none()
            && let Some(bulk) = self.bulk_link().await
            && let Ok(socket) = start(&bulk)
        {
            return Ok(socket);
        }
        start(&link)
    }

    async fn bulk_link(self: &Rc<Self>) -> Option<Link> {
        let link = {
            let mut state = self.state.borrow_mut();
            let live = state
                .bulk
                .as_ref()
                .filter(|bulk| bulk.phase() != crate::hub::LinkPhase::Stopped)
                .cloned();
            if let Some(live) = live {
                live
            } else {
                if state.bulk_retry.is_some_and(|at| !at.passed()) {
                    return None;
                }
                let link = Link::new(
                    LinkOptions {
                        tickets: Rc::new(AccountTickets(Rc::downgrade(self))),
                        dial: self.env.hub.clone(),
                        lane: HubLane::Bulk,
                        hub_url: None,
                        idle: Some(BULK_IDLE),
                    },
                    self.link_changed.clone(),
                );
                state.bulk = Some(link.clone());
                drop(state);
                link.start();
                link
            }
        };
        // A link welcomed once keeps its sessions while it resumes.
        if link.center_url().is_none() {
            ready(self, &link, LINK_WAIT).await;
        }
        let current = self.link().and_then(|main| main.center_url());
        if link.center_url().is_some() && link.center_url() == current {
            return Some(link);
        }
        let mut state = self.state.borrow_mut();
        state.bulk = None;
        state.bulk_retry = Some(Deadline::after(BULK_RETRY));
        drop(state);
        link.stop();
        None
    }
}

struct RelayDialer {
    account: Weak<AccountRuntime>,
    node_id: String,
    share: Option<String>,
}

impl SocketDialer for RelayDialer {
    fn dial(&self, _: &[String]) -> LocalFuture<'_, Result<Rc<dyn Socket>, CoreError>> {
        Box::pin(async move {
            let offline = || CoreError::offline("The online service is not connected.");
            let account = self.account.upgrade().ok_or_else(offline)?;
            let link = account.link().ok_or_else(offline)?;
            if account.suspended() || !ready(&account, &link, LINK_WAIT).await {
                return Err(offline());
            }
            let socket =
                link.open_session(&self.node_id, self.share.as_deref(), SessionKind::Rpc)?;
            Ok(Rc::new(socket) as Rc<dyn Socket>)
        })
    }
}
