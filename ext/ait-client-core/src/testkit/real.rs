//! The core against a real daemon, without NSH: what integration tests drive.

use std::rc::Rc;

use serde_json::Value;

use crate::account::AccountEnvironment;
#[cfg(feature = "testkit")]
use crate::agent::AgentRuntime;
use crate::core::runtime::{CoreRuntime, Environment, platform_dialers};
use crate::store::kv::KvStore;
use crate::store::secrets::SecretStore;
use crate::{CoreError, CoreOptions, HostInput, HostView, TreeSnapshot};

/// A core with real sockets and stores in memory. Runs on a tokio `LocalSet`.
pub struct TestCore(Rc<CoreRuntime>);

impl TestCore {
    /// Starts the core of this thread.
    pub async fn start() -> Self {
        let options = CoreOptions {
            client_version: "0.0.0-test".to_owned(),
            device_name: None,
        };
        let environment = Environment {
            kv: KvStore::memory(),
            secrets: SecretStore::memory(true),
            dialers: platform_dialers(),
            account: AccountEnvironment::platform(),
        };
        let (core, fresh) = CoreRuntime::install(options, environment);
        if fresh {
            core.load().await;
        }
        Self(core)
    }

    /// `Core.addHost`.
    ///
    /// # Errors
    ///
    /// As `Core.addHost` rejects.
    pub async fn add_host(&self, input: HostInput) -> Result<HostView, CoreError> {
        self.0.add_host(input).await
    }

    /// `Core.hosts`.
    #[must_use]
    pub fn hosts(&self) -> Vec<HostView> {
        self.0.hosts()
    }

    /// `Core.tree`.
    #[must_use]
    pub fn tree(&self) -> TreeSnapshot {
        self.0.tree()
    }

    /// `HostSession.request`.
    ///
    /// # Errors
    ///
    /// As the request rejects.
    pub async fn request(
        &self,
        server_id: &str,
        method: &str,
        params: Value,
    ) -> Result<Value, CoreError> {
        self.0.host(server_id)?.request(method, params, None).await
    }

    #[cfg(feature = "testkit")]
    /// Sends every request an agent session builds, about an agent of that id, and returns
    /// what each was answered.
    ///
    /// # Errors
    ///
    /// When the host is unknown.
    pub async fn probe_agent(
        &self,
        server_id: &str,
        agent_id: &str,
    ) -> Result<Vec<(&'static str, Result<(), CoreError>)>, CoreError> {
        let host = self.0.host(server_id)?;
        let runtime = host.agent_runtime(agent_id, || {
            AgentRuntime::new(host.clone(), agent_id.to_owned(), None, false, None)
        });
        Ok(runtime.probe().await)
    }

    /// `Core.shutdown`.
    pub fn shutdown(self) {
        self.0.shutdown();
    }
}
