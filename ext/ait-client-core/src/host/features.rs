//! The features a host has, derived as the SDK does it.

use ait_wire::handshake::ServerInfo;

mod table;

/// What a feature needs.
struct Feature {
    name: &'static str,
    /// One of `flags` is enough.
    any_flag: bool,
    /// Flags the daemon announces.
    flags: &'static [&'static str],
    /// Methods it implements.
    methods: &'static [&'static str],
    /// Not for a guest who sees only a part of the host.
    whole_host: bool,
}

impl Feature {
    fn available(&self, info: &ServerInfo, scoped_guest: bool) -> bool {
        let has_flag = |flag: &&str| info.has_feature(flag);
        let flags = if self.any_flag {
            self.flags.iter().any(has_flag)
        } else {
            self.flags.iter().all(has_flag)
        };
        flags
            && !(self.whole_host && scoped_guest)
            && self.methods.iter().all(|method| info.implements(method))
    }
}

/// The names of the features `info` allows, in the order of the SDK.
pub(super) fn derive(info: &ServerInfo, scoped_guest: bool) -> Vec<String> {
    table::FEATURES
        .iter()
        .filter(|feature| feature.available(info, scoped_guest))
        .map(|feature| feature.name.to_owned())
        .collect()
}

#[cfg(test)]
mod tests;
