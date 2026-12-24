// reqwest's blocking client as the Rust SDK's transport (the crate's default `reqwest` feature; Developer Mode, DM7,
// ENG-728). The generator writes it as src/transport.rs.

use crate::runtime::{HttpRequest, HttpResponse, Transport};

/// Sends each request with reqwest's blocking client (rustls for TLS).
pub struct ReqwestTransport {
    client: reqwest::blocking::Client,
}

impl ReqwestTransport {
    pub fn new() -> ReqwestTransport {
        ReqwestTransport { client: reqwest::blocking::Client::new() }
    }
}

impl Default for ReqwestTransport {
    fn default() -> Self {
        ReqwestTransport::new()
    }
}

impl Transport for ReqwestTransport {
    fn send(&self, request: HttpRequest) -> Result<HttpResponse, String> {
        let method = reqwest::Method::from_bytes(request.method.as_bytes()).map_err(|e| e.to_string())?;
        let mut builder = self.client.request(method, &request.url).timeout(request.timeout);
        for (name, value) in &request.headers {
            builder = builder.header(name.as_str(), value.as_str());
        }
        if let Some(body) = request.body {
            builder = builder.body(body);
        }
        let answer = builder.send().map_err(|e| e.to_string())?;
        let status = answer.status().as_u16();
        let headers = answer.headers().iter().map(|(n, v)| (n.as_str().to_string(), v.to_str().unwrap_or("").to_string())).collect();
        let body = answer.bytes().map_err(|e| e.to_string())?.to_vec();
        Ok(HttpResponse { status, headers, body })
    }
}
