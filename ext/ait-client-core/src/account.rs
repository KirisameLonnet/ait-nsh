use nsh_core::{JsonValue, prelude::*};

use crate::CoreError;
use crate::core::runtime::{CoreRuntime, signals};
use crate::listeners::Post;

mod center;
mod login;
#[cfg(not(target_arch = "wasm32"))]
mod loopback;
mod relay;
mod runtime;
mod service;

pub(crate) use runtime::{AccountEnvironment, AccountRuntime};

/// Where the account is served.
#[derive(Debug, Clone, PartialEq, JsObject)]
#[prop(tag = "kind")]
pub enum CenterChoice {
    /// The center the app picks for this device.
    Auto,
    /// The center in China.
    Cn,
    /// The center for everywhere else.
    Global,
    /// `https://…`; `http:` only for this machine.
    Custom {
        /// The center's address.
        url: String,
    },
}

/// The state of the account.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum AccountPhase {
    /// No account on this device.
    SignedOut,
    /// The browser has the sign-in.
    SigningIn,
    /// Signed in; the first link to the Hub is being made.
    Connecting,
    /// The Hub is linked.
    Online,
    /// The link broke and is being made again.
    Reconnecting,
    /// The app is in the background and let the link go.
    Suspended,
    /// It stopped trying; `error` says why.
    Failed,
}

/// A device of the account.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AccountNode {
    /// The device's id at the center.
    pub node_id: String,
    /// The name it registered with.
    pub name: String,
    /// Its operating system.
    pub platform: String,
    /// It has a link to the Hub.
    pub online: bool,
    /// This device.
    pub current: bool,
}

/// The account.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AccountView {
    /// How far the account is.
    pub phase: AccountPhase,
    /// The center the user chose.
    pub center: CenterChoice,
    /// The center in use.
    #[prop(nullable)]
    pub center_url: Option<String>,
    /// The name of the signed-in user.
    #[prop(nullable)]
    pub user_name: Option<String>,
    /// The device's key is kept by the system and was accepted.
    pub device_verified: bool,
    /// The system has no key store: the sign-in and host passwords end with the app.
    pub credential_persistence_unavailable: bool,
    /// What went wrong last.
    #[prop(nullable)]
    pub error: Option<CoreError>,
}

/// A sign-in the browser finishes.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct LoginRequest {
    /// Open it in the browser.
    pub url: String,
    /// Until when it can be finished, in epoch milliseconds.
    pub expires_at_ms: f64,
}

impl Post<AccountView> for Callback<AccountView> {
    fn post_value(&self, value: AccountView) {
        self.post(value);
    }
}

fn account() -> Result<std::rc::Rc<AccountRuntime>, CoreError> {
    Ok(CoreRuntime::require()?.account().clone())
}

/// The online service: sign-in, devices, hosts of the account.
#[module]
pub struct Account;

#[module]
impl Account {
    /// The account now.
    pub fn view() -> AccountView {
        CoreRuntime::current().map_or_else(
            || AccountView {
                phase: AccountPhase::SignedOut,
                center: CenterChoice::Auto,
                center_url: None,
                user_name: None,
                device_verified: false,
                credential_persistence_unavailable: false,
                error: None,
            },
            |core| core.account().view(),
        )
    }

    /// Hears its changes.
    pub fn on_change(#[args(view)] listener: Callback<AccountView>) -> Stop {
        signals().account.add_callback(listener)
    }

    /// Chooses the center; signs out when the account is of another.
    pub async fn set_center(center: CenterChoice) -> Result<(), JsError> {
        Ok(account()?.set_center(center).await?)
    }

    /// Starts a sign-in (PKCE); `redirectUri` is the app's scheme or page.
    pub async fn begin_login(redirect_uri: String) -> Result<LoginRequest, JsError> {
        Ok(account()?.begin_login(&redirect_uri).await?)
    }

    /// Starts a sign-in the browser finishes on a listener of this machine (desktops): open
    /// `url`; the account changes once the browser comes back.
    pub async fn begin_loopback_login() -> Result<LoginRequest, JsError> {
        #[cfg(not(target_arch = "wasm32"))]
        {
            Ok(account()?.begin_loopback_login().await?)
        }
        #[cfg(target_arch = "wasm32")]
        {
            Err(CoreError::invalid_input("This platform cannot listen for a sign-in.").into())
        }
    }

    /// Ends it with the address the browser came back to.
    pub async fn complete_login(callback_url: String) -> Result<(), JsError> {
        Ok(account()?.complete_login(&callback_url).await?)
    }

    /// Gives a started sign-in up.
    pub fn cancel_login() {
        if let Some(core) = CoreRuntime::current() {
            core.account().cancel_login();
        }
    }

    /// Signs out on this device. The device stays in the account until `removeNode`.
    pub async fn logout() -> Result<(), JsError> {
        account()?.logout().await;
        Ok(())
    }

    /// The account's devices.
    pub async fn nodes() -> Result<Vec<AccountNode>, JsError> {
        Ok(account()?.nodes().await?)
    }

    /// Removes a device.
    pub async fn remove_node(node_id: String) -> Result<(), JsError> {
        Ok(account()?.remove_node(&node_id).await?)
    }

    /// Calls the center's API (shares, invitations, device approval) with the account's
    /// credentials: `path` starts with `/v1/`.
    pub async fn request(
        method: String,
        path: String,
        body: Option<JsonValue>,
    ) -> Result<JsonValue, JsError> {
        Ok(account()?.request(&method, &path, body).await?)
    }
}

#[cfg(test)]
mod tests;
