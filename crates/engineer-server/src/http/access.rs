//! The access key that ties the control plane to the person who started it.
//!
//! The API can read files and start shells, so being able to reach the port is not
//! enough. `engineer ui` prints a link with the key, and opening it once stores the
//! key as a cookie in that browser. The key file is readable by its owner only. The key
//! never comes from the environment, which every agent and terminal inherits.

use std::net::SocketAddr;
use std::path::Path;

use axum::http::{header, HeaderMap, Uri};
use engineer_core::error::Result;
use engineer_core::store::crypto::load_or_create_key_file;

const KEY_FILE: &str = "ui.key";
const COOKIE_MAX_AGE_SECONDS: u32 = 365 * 24 * 60 * 60;

pub(crate) struct Access {
    addr: SocketAddr,
    token: String,
}

impl Access {
    pub(crate) fn load(global_config_path: &Path, addr: SocketAddr) -> Result<Self> {
        let key = load_or_create_key_file(global_config_path, KEY_FILE, "ui_key")?;
        let token = key.iter().map(|byte| format!("{byte:02x}")).collect();
        Ok(Self { addr, token })
    }

    /// The link that signs a browser in.
    pub(crate) fn link(&self) -> String {
        format!("http://{}/?token={}", self.addr, self.token)
    }

    /// How to see the link again.
    pub(crate) fn link_command(&self) -> String {
        format!("engineer ui --print-link --port {}", self.addr.port())
    }

    /// Whether this is the link from [`Access::link`] being opened.
    pub(crate) fn is_sign_in(&self, uri: &Uri) -> bool {
        uri.path() == "/"
            && uri
                .query()
                .unwrap_or("")
                .split('&')
                .filter_map(|pair| pair.strip_prefix("token="))
                .any(|token| self.matches(token.as_bytes()))
    }

    pub(crate) fn set_cookie(&self) -> String {
        format!(
            "{}={}; Path=/; HttpOnly; SameSite=Lax; Max-Age={COOKIE_MAX_AGE_SECONDS}",
            self.cookie_name(),
            self.token
        )
    }

    pub(crate) fn is_signed_in(&self, headers: &HeaderMap) -> bool {
        let name = self.cookie_name();
        headers
            .get_all(header::COOKIE)
            .iter()
            .flat_map(|cookies| cookies.as_bytes().split(|byte| *byte == b';'))
            .filter_map(|cookie| cookie.trim_ascii().strip_prefix(name.as_bytes()))
            .filter_map(|rest| rest.strip_prefix(b"="))
            .any(|value| self.matches(value))
    }

    /// Browsers share cookies between the ports of a host, so each port gets its own.
    fn cookie_name(&self) -> String {
        format!("ecplane_{}", self.addr.port())
    }

    /// Compares without stopping at the first difference, which would leak its position.
    fn matches(&self, candidate: &[u8]) -> bool {
        candidate.len() == self.token.len()
            && candidate
                .iter()
                .zip(self.token.as_bytes())
                .fold(0, |difference, (a, b)| difference | (a ^ b))
                == 0
    }
}
