//! The HTTPS requests of the account: one call, one bounded answer. Redirects are never
//! followed, so a credential reaches only the address it was made for.

use std::rc::Rc;
use std::time::Duration;

use crate::bridge::LocalFuture;

/// The most bytes of an answer.
pub(crate) const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;

/// A request. It carries credentials, so it has no `Debug`.
pub(crate) struct HttpRequest {
    pub(crate) method: String,
    pub(crate) url: String,
    pub(crate) headers: Vec<(&'static str, String)>,
    pub(crate) body: Option<Vec<u8>>,
    pub(crate) timeout: Duration,
}

pub(crate) struct HttpResponse {
    pub(crate) status: u16,
    pub(crate) body: Vec<u8>,
}

/// Why no answer came. It names no address, which could carry a secret.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub(crate) enum HttpFailure {
    #[error("the service could not be reached")]
    Unreachable,
    #[error("the service did not answer in time")]
    Timeout,
    #[error("the service's answer is too large")]
    TooLarge,
}

/// Sends requests; tests answer them in memory.
pub(crate) trait HttpClient {
    fn send(&self, request: HttpRequest)
    -> LocalFuture<'static, Result<HttpResponse, HttpFailure>>;
}

/// The platform's client: rustls natively, `fetch` in a browser.
pub(crate) fn platform() -> Rc<dyn HttpClient> {
    Rc::new(PlatformHttp)
}

struct PlatformHttp;

impl HttpClient for PlatformHttp {
    fn send(
        &self,
        request: HttpRequest,
    ) -> LocalFuture<'static, Result<HttpResponse, HttpFailure>> {
        #[cfg(not(target_arch = "wasm32"))]
        {
            Box::pin(async move {
                crate::core::runtime::blocking(move || native::send(&request))
                    .await
                    .unwrap_or(Err(HttpFailure::Unreachable))
            })
        }
        #[cfg(target_arch = "wasm32")]
        {
            Box::pin(web::send(request))
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
mod native {
    use super::{HttpFailure, HttpRequest, HttpResponse, MAX_RESPONSE_BYTES};

    pub(super) fn send(request: &HttpRequest) -> Result<HttpResponse, HttpFailure> {
        let builder = ureq::Agent::config_builder()
            .timeout_global(Some(request.timeout))
            .http_status_as_error(false)
            .max_redirects(0)
            .max_redirects_will_error(false);
        // A proxy would read a plain request, so this machine is always reached directly.
        let builder = if request.url.starts_with("http:") {
            builder.proxy(None)
        } else {
            builder
        };
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
        let builder = builder.tls_config(
            ureq::tls::TlsConfig::builder()
                .root_certs(ureq::tls::RootCerts::PlatformVerifier)
                .build(),
        );
        let agent: ureq::Agent = builder.build().into();
        let mut call = ureq::http::Request::builder()
            .method(request.method.as_str())
            .uri(&request.url);
        for (name, value) in &request.headers {
            call = call.header(*name, value);
        }
        let response = match &request.body {
            Some(body) => call
                .body(body.as_slice())
                .map_err(|_| HttpFailure::Unreachable)
                .and_then(|call| agent.run(call).map_err(|error| failure(&error))),
            None => call
                .body(())
                .map_err(|_| HttpFailure::Unreachable)
                .and_then(|call| agent.run(call).map_err(|error| failure(&error))),
        };
        let mut response = response?;
        let status = response.status().as_u16();
        let body = response
            .body_mut()
            .with_config()
            .limit(MAX_RESPONSE_BYTES as u64)
            .read_to_vec()
            .map_err(|error| failure(&error))?;
        Ok(HttpResponse { status, body })
    }

    fn failure(error: &ureq::Error) -> HttpFailure {
        match error {
            ureq::Error::Timeout(_) => HttpFailure::Timeout,
            ureq::Error::BodyExceedsLimit(_) => HttpFailure::TooLarge,
            _ => HttpFailure::Unreachable,
        }
    }
}

#[cfg(target_arch = "wasm32")]
mod web {
    use js_sys::{Reflect, Uint8Array};
    use wasm_bindgen::{JsCast as _, JsValue};
    use wasm_bindgen_futures::JsFuture;
    use web_sys::{
        AbortController, Headers, ReadableStreamDefaultReader, Request, RequestInit,
        RequestRedirect, Response,
    };

    use super::{HttpFailure, HttpRequest, HttpResponse, MAX_RESPONSE_BYTES};

    /// Aborts the request when it is given up.
    struct Abort(AbortController);

    impl Drop for Abort {
        fn drop(&mut self) {
            self.0.abort();
        }
    }

    pub(super) async fn send(request: HttpRequest) -> Result<HttpResponse, HttpFailure> {
        let timeout = request.timeout;
        crate::time::timeout(timeout, fetch(request))
            .await
            .map_err(|()| HttpFailure::Timeout)?
    }

    async fn fetch(request: HttpRequest) -> Result<HttpResponse, HttpFailure> {
        let unreachable = |_: JsValue| HttpFailure::Unreachable;
        let window = web_sys::window().ok_or(HttpFailure::Unreachable)?;
        let abort = Abort(AbortController::new().map_err(unreachable)?);
        let headers = Headers::new().map_err(unreachable)?;
        for (name, value) in &request.headers {
            headers.set(name, value).map_err(unreachable)?;
        }
        let init = RequestInit::new();
        init.set_method(&request.method);
        init.set_headers(&headers);
        init.set_redirect(RequestRedirect::Error);
        init.set_signal(Some(&abort.0.signal()));
        if let Some(body) = &request.body {
            init.set_body(&Uint8Array::from(body.as_slice()));
        }
        let call = Request::new_with_str_and_init(&request.url, &init).map_err(unreachable)?;
        let response: Response = JsFuture::from(window.fetch_with_request(&call))
            .await
            .map_err(unreachable)?
            .dyn_into()
            .map_err(unreachable)?;
        let status = response.status();
        let mut body = Vec::new();
        if let Some(stream) = response.body() {
            let reader: ReadableStreamDefaultReader = stream
                .get_reader()
                .dyn_into()
                .map_err(|_| HttpFailure::Unreachable)?;
            loop {
                let chunk = JsFuture::from(reader.read()).await.map_err(unreachable)?;
                let done = Reflect::get(&chunk, &"done".into()).map_err(unreachable)?;
                if done.as_bool() != Some(false) {
                    break;
                }
                let value = Reflect::get(&chunk, &"value".into()).map_err(unreachable)?;
                let value = Uint8Array::new(&value);
                if body.len() + value.length() as usize > MAX_RESPONSE_BYTES {
                    return Err(HttpFailure::TooLarge);
                }
                body.extend(value.to_vec());
            }
        }
        Ok(HttpResponse { status, body })
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests;
