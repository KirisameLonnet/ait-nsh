use super::{HOSTS_KEY, default_preferences};
use crate::bridge::{LocalDaemon, Secret, set_local_daemon};
use crate::store::kv::KvBackend;
use crate::store::secrets::SecretBackend;
use crate::testkit::harness::{World, input, local, online, until};
use crate::{HostStatus, SendBehavior};

#[tokio::test(start_paused = true)]
async fn adding_a_host_twice_keeps_one_and_its_token_out_of_the_kv() {
    local(async {
        let world = World::new();
        let _daemon = world.daemon("a:1", "srv_a");
        world.daemon("b:1", "srv_a");
        let core = world.start().await;
        let probe = core.probe_host(input("a", 1, None)).await.expect("probed");
        assert_eq!((probe.server_id.as_str(), probe.known), ("srv_a", false));
        assert!(core.hosts().is_empty(), "a probe keeps nothing");

        for address in ["a", "a", "b"] {
            core.add_host(input(address, 1, Some("tok-123")))
                .await
                .expect("added");
        }
        let view = online(&core, "srv_a").await;
        assert_eq!(core.hosts().len(), 1);
        assert_eq!(view.connections.len(), 2);

        let saved = world.kv.get(HOSTS_KEY).expect("saved");
        assert!(saved.contains("srv_a") && !saved.contains("tok-123"));
        assert!(!format!("{view:?}").contains("tok-123"));
        let account = "host:srv_a:ws://a:1";
        assert!(
            world
                .secrets
                .get_secret(account)
                .expect("readable")
                .is_some()
        );

        core.remove_host("srv_a", Some("ws://a:1"))
            .await
            .expect("removed one");
        assert!(
            world
                .secrets
                .get_secret(account)
                .expect("readable")
                .is_none()
        );
        core.remove_host("srv_a", None).await.expect("removed");
        assert!(core.hosts().is_empty());
        let error = core.remove_host("srv_a", None).await.expect_err("unknown");
        assert_eq!(error.code, "core_unknown_host");
        core.shutdown();
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn saved_hosts_and_preferences_return_after_a_shutdown() {
    local(async {
        let world = World::new();
        let _daemon = world.daemon("a:1", "srv_a");
        let core = world.start().await;
        core.add_host(input("a", 1, Some("tok")))
            .await
            .expect("added");
        core.rename_host("srv_a", " Studio ").expect("renamed");
        let mut preferences = default_preferences();
        preferences.send_behavior = SendBehavior::Queue;
        preferences.terminal_scrollback = u32::MAX;
        core.set_preferences(preferences);
        let client_id = core.client_id().to_owned();
        core.shutdown();

        let core = world.start().await;
        assert_eq!(core.client_id(), client_id);
        assert_eq!(core.preferences().send_behavior, SendBehavior::Queue);
        assert_eq!(core.preferences().terminal_scrollback, 1_000_000);
        assert_eq!(online(&core, "srv_a").await.label, "Studio");
        core.shutdown();
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn the_announced_daemon_is_never_saved() {
    local(async {
        let world = World::new();
        let _daemon = world.daemon("127.0.0.1:9", "srv_local");
        let core = world.start().await;
        set_local_daemon(Some(LocalDaemon {
            connect_address: "127.0.0.1:9".to_owned(),
            token: Secret::new("local-token"),
            server_id: "srv_local".to_owned(),
        }));
        assert!(online(&core, "srv_local").await.is_local);
        assert!(
            !world
                .kv
                .get(HOSTS_KEY)
                .unwrap_or_default()
                .contains("srv_local")
        );
        let account = "host:srv_local:ws://127.0.0.1:9";
        assert!(
            world
                .secrets
                .get_secret(account)
                .expect("readable")
                .is_none()
        );

        set_local_daemon(None);
        until("the host is gone", || core.hosts().is_empty()).await;
        core.shutdown();
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn an_unreachable_host_stays_offline_and_returns() {
    local(async {
        let world = World::new();
        let daemon = world.daemon("a:1", "srv_a");
        let core = world.start().await;
        core.add_host(input("a", 1, None)).await.expect("added");
        online(&core, "srv_a").await;
        world.unplug("a:1");
        let host = core.host("srv_a").expect("known");
        until("offline", || host.status() == HostStatus::Offline).await;
        assert!(host.view().next_retry_at_ms.is_some());
        world.serve("a:1", daemon);
        online(&core, "srv_a").await;
        core.shutdown();
    })
    .await;
}
