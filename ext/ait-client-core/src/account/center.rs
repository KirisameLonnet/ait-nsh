//! Which service holds the account. Behaviour of `account-session.ts`.

use serde::{Deserialize, Serialize};
use url::{Host, Url};

use crate::{CenterChoice, CoreError};

/// The official center in China, and the default.
pub(crate) const CN_CENTER: &str = "https://aitapp.cn/api";
/// The official center for everywhere else; it shares accounts with [`CN_CENTER`].
pub(crate) const GLOBAL_CENTER: &str = "https://hub.ait-app.com/api";
/// Former official addresses.
const FORMER: [&str; 2] = [
    "https://dash.ait-app.com:8443/api",
    "https://aitapp.cn:8443/api",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Region {
    Cn,
    Global,
}

impl Region {
    pub(crate) const fn center(self) -> &'static str {
        match self {
            Self::Cn => CN_CENTER,
            Self::Global => GLOBAL_CENTER,
        }
    }

    pub(crate) const fn other(self) -> Self {
        match self {
            Self::Cn => Self::Global,
            Self::Global => Self::Cn,
        }
    }

    pub(crate) fn of(center: &str) -> Option<Self> {
        [Self::Cn, Self::Global]
            .into_iter()
            .find(|region| region.center() == center)
    }
}

/// The choice as it is saved.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SavedCenter {
    pub(crate) mode: String,
    #[serde(default)]
    pub(crate) url: Option<String>,
    #[serde(default)]
    pub(crate) last_region: Option<Region>,
}

impl SavedCenter {
    pub(crate) fn of(choice: &CenterChoice, last_region: Option<Region>) -> Self {
        let (mode, url) = match choice {
            CenterChoice::Auto => ("auto", None),
            CenterChoice::Cn => ("cn", None),
            CenterChoice::Global => ("global", None),
            CenterChoice::Custom { url } => ("custom", Some(url.clone())),
        };
        Self {
            mode: mode.to_owned(),
            url,
            last_region,
        }
    }

    /// The saved choice; one that no longer reads is `auto`.
    pub(crate) fn choice(&self) -> CenterChoice {
        match self.mode.as_str() {
            "cn" => CenterChoice::Cn,
            "global" => CenterChoice::Global,
            "custom" => self
                .url
                .clone()
                .and_then(|url| checked(CenterChoice::Custom { url }).ok())
                .unwrap_or(CenterChoice::Auto),
            _ => CenterChoice::Auto,
        }
    }
}

fn invalid() -> CoreError {
    CoreError::invalid_input(
        "The service URL must use HTTPS. HTTP is allowed only for this machine.",
    )
}

/// Whether `url` names this machine.
pub(crate) fn is_loopback(url: &Url) -> bool {
    match url.host() {
        Some(Host::Domain(name)) => name == "localhost",
        Some(Host::Ipv4(address)) => address.is_loopback(),
        Some(Host::Ipv6(address)) => address.is_loopback(),
        None => false,
    }
}

/// The canonical form of a center's address.
pub(crate) fn normalize(value: &str) -> Result<String, CoreError> {
    let url = Url::parse(value.trim()).map_err(|_| invalid())?;
    let secure = url.scheme() == "https" || (url.scheme() == "http" && is_loopback(&url));
    if !secure
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid());
    }
    let center = url.as_str().trim_end_matches('/').to_owned();
    Ok(if FORMER.contains(&center.as_str()) {
        CN_CENTER.to_owned()
    } else {
        center
    })
}

/// A choice with a canonical address; a custom official one becomes its region.
pub(crate) fn checked(choice: CenterChoice) -> Result<CenterChoice, CoreError> {
    Ok(match choice {
        CenterChoice::Custom { url } => {
            let center = normalize(&url)?;
            match Region::of(&center) {
                Some(Region::Cn) => CenterChoice::Cn,
                Some(Region::Global) => CenterChoice::Global,
                None => CenterChoice::Custom { url: center },
            }
        }
        other => other,
    })
}

/// Whether an account of `center` belongs to the choice.
pub(crate) fn allows(choice: &CenterChoice, center: &str) -> bool {
    match choice {
        CenterChoice::Auto => Region::of(center).is_some(),
        CenterChoice::Cn => center == CN_CENTER,
        CenterChoice::Global => center == GLOBAL_CENTER,
        CenterChoice::Custom { url } => center == url,
    }
}
