//! The protocols of a daemon and of the Hub: types and codecs. No sockets, no nsh, no clock.
//!
//! One WebSocket message is one unit everywhere here. A text message is a JSON envelope
//! ([`envelope`]); a binary message is one frame ([`frames`] to a daemon, [`hub`] to the Hub).
//! Decoders take whole messages, never panic on bad input, and refuse messages that are cut short
//! or that have bytes left over.

pub mod base64_data;
pub mod capabilities;
pub mod device_proof;
pub mod envelope;
pub mod events;
pub mod frames;
pub mod handshake;
pub mod hub;
pub mod id;
mod lenient;
pub mod methods;
pub mod retry;
pub mod types;

#[cfg(test)]
mod test_support;
