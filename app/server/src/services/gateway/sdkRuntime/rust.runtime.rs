// The part of Silo's Rust SDK that is not generated (Developer Mode, DM7, ENG-728): signing in, tokens refreshed with
// rotation, retries that honour Retry-After, idempotency keys, paging and errors by code. Blocking calls over a
// Transport: reqwest's blocking client by default (the crate's `reqwest` feature), or any of your own. Base64, SHA-256
// and the encodings are here on std, so the crate needs serde and serde_json and nothing else beyond its transport.
// The generator (services/gateway/sdkRust.service.ts) writes it as src/runtime.rs.
//
// The lines marked @generated are replaced when an SDK is made, with its Silo's address and its version.

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;
use std::collections::hash_map::RandomState;
use std::fmt;
use std::hash::{BuildHasher, Hasher};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// The Silo this SDK talks to unless told otherwise.
pub const SILO_URL: &str = "http://localhost"; // @generated:url
/// This SDK's version.
pub const SDK_VERSION: &str = "0.0.0"; // @generated:version
const OAUTH: [&str; 4] = ["/api/v1/oauth/token", "/api/v1/oauth/revoke", "/api/v1/oauth/device_authorization", "/oauth/authorize/"]; // @generated:oauth

/// One HTTP request, as a Transport sends it.
#[derive(Debug, Clone)]
pub struct HttpRequest {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<Vec<u8>>,
    pub timeout: Duration,
}

/// One HTTP answer, of any status.
#[derive(Debug, Clone)]
pub struct HttpResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl HttpResponse {
    /// A header's value, its name in any case.
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(n, _)| n.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }
}

/// What sends requests: an Err is a request that never got an answer (Silo unreachable, a timeout).
pub trait Transport: Send + Sync {
    fn send(&self, request: HttpRequest) -> Result<HttpResponse, String>;
}

/// What Silo refused or could not do: `code` names it (every code is in error_codes()).
#[derive(Debug, Clone, PartialEq)]
pub struct Error {
    pub status: u16,
    pub code: String,
    pub category: String,
    pub message: String,
    pub retryable: Option<bool>,
    pub retry_after_seconds: Option<f64>,
    pub details: Option<Value>,
    pub issues: Option<Value>,
    pub correlation_id: Option<String>,
}

impl Error {
    fn new(status: u16, code: &str, category: &str, message: impl Into<String>) -> Error {
        Error { status, code: code.into(), category: category.into(), message: message.into(), retryable: None, retry_after_seconds: None, details: None, issues: None, correlation_id: None }
    }

    /// Whether this is Silo's refusal with this code.
    pub fn is_code(&self, code: &str) -> bool {
        self.code == code
    }

    /// Whether Silo said the request may be sent again.
    pub fn can_retry(&self) -> bool {
        self.retryable.unwrap_or(self.status == 429 || self.status == 503)
    }

    fn from_answer(answer: &HttpResponse) -> Error {
        let body: Value = serde_json::from_slice(&answer.body).unwrap_or(Value::Null);
        let e = body.get("error").cloned().unwrap_or(Value::Null);
        let text = |k: &str| e.get(k).and_then(Value::as_str).map(str::to_string);
        let category = text("category").unwrap_or_else(|| category_of(answer.status).to_string());
        Error {
            status: answer.status,
            code: text("code").unwrap_or_else(|| category.clone()),
            message: text("message").unwrap_or_else(|| {
                if body.is_null() { String::from_utf8_lossy(&answer.body).chars().take(300).collect() } else { format!("Silo answered {}", answer.status) }
            }),
            category,
            retryable: e.get("retryable").and_then(Value::as_bool),
            retry_after_seconds: e.get("retryAfterSeconds").and_then(Value::as_f64),
            details: e.get("details").cloned(),
            issues: e.get("issues").cloned(),
            correlation_id: answer.header("x-correlation-id").map(str::to_string),
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "silo: {}: {}", self.code, self.message)
    }
}

impl std::error::Error for Error {}

fn category_of(status: u16) -> &'static str {
    match status {
        400 => "validation",
        401 => "unauthenticated",
        403 => "forbidden",
        404 => "not_found",
        409 => "conflict",
        422 => "bounds",
        429 => "rate_limited",
        503 => "unavailable",
        504 => "timeout",
        s if s >= 500 => "internal",
        _ => "validation",
    }
}

/// An access token and, for a person's sign-in, the refresh token that replaces itself each time it is used.
#[derive(Debug, Clone, PartialEq)]
pub struct Tokens {
    pub access_token: String,
    pub expires_at: SystemTime,
    pub refresh_token: Option<String>,
    pub scope: Option<String>,
}

/// How a client signs in.
#[derive(Debug, Clone)]
pub enum Credentials {
    /// A developer credential's or an API client's id and secret, with the scopes to ask for.
    ClientCredentials { client_id: String, client_secret: String, scopes: Vec<String> },
    /// A person's sign-in from sign_in_with_browser or sign_in_with_device.
    Refresh { refresh_token: String, client_id: String, client_secret: Option<String>, access_token: Option<String>, expires_at: Option<SystemTime> },
    /// An access token you already hold (it is not renewed).
    AccessToken(String),
}

/// How a client behaves; Options::new(credentials) gives the defaults.
pub struct Options {
    pub credentials: Credentials,
    /// The Silo's address; the one this SDK was downloaded from if None.
    pub url: Option<String>,
    /// Told each new token: keep the refresh token, since each one works once.
    pub on_tokens: Option<Box<dyn Fn(&Tokens) + Send + Sync>>,
    /// How many times a request refused for load (429, 503) is sent again.
    pub max_retries: u32,
    /// The longest wait before sending again; a longer Retry-After ends the retries.
    pub max_retry_wait: Duration,
    /// How long one attempt may take.
    pub timeout: Duration,
    pub user_agent: Option<String>,
}

impl Options {
    pub fn new(credentials: Credentials) -> Options {
        Options { credentials, url: None, on_tokens: None, max_retries: 3, max_retry_wait: Duration::from_secs(60), timeout: Duration::from_secs(60), user_agent: None }
    }
}

/// One route as the generated methods describe it.
#[derive(Debug, Clone, Copy)]
pub struct Operation {
    pub name: &'static str,
    pub method: &'static str,
    pub path: &'static str,
    pub keyed: bool,
    pub signed_in: bool,
    /// For a route that pages: the response field holding the next position, and where it goes ("query" or a parameter).
    pub paging: Option<(&'static str, &'static str)>,
}

/// An operation's path and query parameters, as the generated Params types give them.
pub trait Params {
    fn encode(&self, path: &mut Vec<(&'static str, String)>, query: &mut Vec<(String, String)>);
}

/// A parameter's value as text.
pub trait ParamText {
    fn param_text(&self) -> String;
}

impl ParamText for String {
    fn param_text(&self) -> String {
        self.clone()
    }
}
impl ParamText for i64 {
    fn param_text(&self) -> String {
        self.to_string()
    }
}
impl ParamText for f64 {
    fn param_text(&self) -> String {
        self.to_string()
    }
}
impl ParamText for bool {
    fn param_text(&self) -> String {
        self.to_string()
    }
}
impl ParamText for Value {
    fn param_text(&self) -> String {
        match self {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        }
    }
}

/// Silo's API: every generated method is a call through it.
pub struct Client {
    url: String,
    credentials: Credentials,
    on_tokens: Option<Box<dyn Fn(&Tokens) + Send + Sync>>,
    max_retries: u32,
    max_retry_wait: Duration,
    timeout: Duration,
    user_agent: String,
    transport: Box<dyn Transport>,
    tokens: Mutex<Option<Tokens>>,
}

fn user_agent_of(given: Option<String>) -> String {
    given.unwrap_or_else(|| format!("silo-sdk-rust/{}", SDK_VERSION))
}

impl Client {
    /// A client sending through reqwest's blocking client.
    #[cfg(feature = "reqwest")]
    pub fn new(options: Options) -> Client {
        Client::with_transport(options, crate::transport::ReqwestTransport::new())
    }

    /// A client sending through your own transport.
    pub fn with_transport(options: Options, transport: impl Transport + 'static) -> Client {
        let tokens = match &options.credentials {
            Credentials::Refresh { refresh_token, access_token: Some(access), expires_at, .. } => Some(Tokens {
                access_token: access.clone(), expires_at: expires_at.unwrap_or(UNIX_EPOCH), refresh_token: Some(refresh_token.clone()), scope: None,
            }),
            _ => None,
        };
        Client {
            url: options.url.unwrap_or_else(|| SILO_URL.to_string()).trim_end_matches('/').to_string(),
            credentials: options.credentials,
            on_tokens: options.on_tokens,
            max_retries: options.max_retries,
            max_retry_wait: options.max_retry_wait,
            timeout: options.timeout,
            user_agent: user_agent_of(options.user_agent),
            transport: Box::new(transport),
            tokens: Mutex::new(tokens),
        }
    }

    /// The Silo the client talks to.
    pub fn url(&self) -> &str {
        &self.url
    }

    /// The tokens the client holds now, to keep between runs.
    pub fn tokens(&self) -> Option<Tokens> {
        self.tokens.lock().map(|t| t.clone()).unwrap_or(None)
    }

    /// An access token: the one held while it has more than a minute left, otherwise a new one (one at a time).
    pub fn access_token(&self, fresh: bool) -> Result<String, Error> {
        if let Credentials::AccessToken(token) = &self.credentials {
            return Ok(token.clone());
        }
        let mut held = self.tokens.lock().map_err(|_| Error::new(0, "sdk.poisoned", "internal", "a sign-in failed part-way"))?;
        if let Some(t) = held.as_ref() {
            let left = t.expires_at.duration_since(SystemTime::now()).unwrap_or(Duration::ZERO);
            if !fresh && left > Duration::from_secs(60) {
                return Ok(t.access_token.clone());
            }
        }
        let tokens = match &self.credentials {
            Credentials::Refresh { refresh_token, client_id, client_secret, .. } => {
                let refresh = held.as_ref().and_then(|t| t.refresh_token.clone()).unwrap_or_else(|| refresh_token.clone());
                let mut t = token_request(self.transport.as_ref(), &self.url, &[("grant_type", "refresh_token"), ("refresh_token", &refresh)], client_id, client_secret.as_deref(), &self.user_agent, self.timeout)?;
                if t.refresh_token.is_none() {
                    t.refresh_token = Some(refresh);
                }
                t
            }
            Credentials::ClientCredentials { client_id, client_secret, scopes } => {
                let scope = scopes.join(" ");
                let mut form = vec![("grant_type", "client_credentials")];
                if !scope.is_empty() {
                    form.push(("scope", &scope));
                }
                token_request(self.transport.as_ref(), &self.url, &form, client_id, Some(client_secret), &self.user_agent, self.timeout)?
            }
            Credentials::AccessToken(_) => unreachable!(),
        };
        *held = Some(tokens.clone());
        drop(held);
        if let Some(told) = &self.on_tokens {
            told(&tokens);
        }
        Ok(tokens.access_token)
    }

    /// Ends a person's sign-in: its refresh token and every session from it (RFC 7009).
    pub fn sign_out(&self) -> Result<(), Error> {
        if let Credentials::Refresh { refresh_token, client_id, client_secret, .. } = &self.credentials {
            let token = self.tokens().and_then(|t| t.refresh_token).unwrap_or_else(|| refresh_token.clone());
            let mut form = vec![("token", token.as_str()), ("token_type_hint", "refresh_token")];
            let mut headers = vec![("content-type".to_string(), "application/x-www-form-urlencoded".to_string()), ("user-agent".to_string(), self.user_agent.clone())];
            match client_secret {
                Some(secret) => headers.push(("authorization".to_string(), basic(client_id, secret))),
                None => form.push(("client_id", client_id.as_str())),
            }
            let request = HttpRequest { method: "POST".into(), url: format!("{}{}", self.url, OAUTH[1]), headers, body: Some(form_encode(&form).into_bytes()), timeout: self.timeout };
            self.transport.send(request).map_err(|e| Error::new(0, "sdk.unreachable", "source_unreachable", e))?;
            if let Ok(mut held) = self.tokens.lock() {
                *held = None;
            }
        }
        Ok(())
    }

    /// One route with its parameters already encoded: the raw answer, or the refusal.
    pub fn call(&self, op: &Operation, path: &[(&'static str, String)], query: &[(String, String)], body: Option<Vec<u8>>, idempotency_key: Option<&str>) -> Result<Vec<u8>, Error> {
        let mut route = op.path.to_string();
        for (name, value) in path {
            route = route.replace(&format!("{{{}}}", name), &percent(value));
        }
        let mut url = format!("{}{}", self.url, route);
        if !query.is_empty() {
            let pairs: Vec<(&str, &str)> = query.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
            url.push('?');
            url.push_str(&form_encode(&pairs));
        }
        let key = if op.keyed { Some(idempotency_key.map(str::to_string).unwrap_or_else(new_idempotency_key)) } else { None };
        let safe = op.method == "GET" || key.is_some();
        let mut refreshed = false;
        let mut attempt: u32 = 0;
        loop {
            let mut headers = vec![("accept".to_string(), "application/json".to_string()), ("user-agent".to_string(), self.user_agent.clone())];
            if body.is_some() {
                headers.push(("content-type".to_string(), "application/json".to_string()));
            }
            if let Some(k) = &key {
                headers.push(("idempotency-key".to_string(), k.clone()));
            }
            if op.signed_in {
                headers.push(("authorization".to_string(), format!("Bearer {}", self.access_token(false)?)));
            }
            let request = HttpRequest { method: op.method.to_string(), url: url.clone(), headers, body: body.clone(), timeout: self.timeout };
            let answer = match self.transport.send(request) {
                Ok(answer) => answer,
                Err(failure) => {
                    if safe && attempt < self.max_retries {
                        std::thread::sleep(backoff(attempt));
                        attempt += 1;
                        continue;
                    }
                    return Err(Error::new(0, "sdk.unreachable", "source_unreachable", format!("{}: Silo could not be reached ({})", op.name, failure)));
                }
            };
            if (200..300).contains(&answer.status) {
                return Ok(answer.body);
            }
            let refusal = Error::from_answer(&answer);
            let fixed = matches!(self.credentials, Credentials::AccessToken(_));
            if answer.status == 401 && op.signed_in && !refreshed && !fixed {
                refreshed = true;
                self.access_token(true)?;
                continue;
            }
            if (answer.status == 429 || answer.status == 503) && refusal.can_retry() && attempt < self.max_retries {
                let wait = answer.header("retry-after").and_then(|h| h.trim().parse::<f64>().ok()).or(refusal.retry_after_seconds)
                    .map(|s| Duration::from_secs_f64(s.max(0.0))).unwrap_or_else(|| backoff(attempt));
                if wait <= self.max_retry_wait {
                    std::thread::sleep(wait);
                    attempt += 1;
                    continue;
                }
            }
            return Err(refusal);
        }
    }

    /// One route, typed: params fill its path and query, body is sent as JSON, the answer is read as R.
    pub fn send<B: Serialize, R: DeserializeOwned>(&self, op: &Operation, params: Option<&dyn Params>, body: Option<&B>, idempotency_key: Option<&str>) -> Result<R, Error> {
        let (mut path, mut query) = (Vec::new(), Vec::new());
        if let Some(p) = params {
            p.encode(&mut path, &mut query);
        }
        let payload = match body {
            Some(b) => Some(serde_json::to_vec(b).map_err(|e| Error::new(0, "sdk.encoding", "validation", e.to_string()))?),
            None => None,
        };
        let raw = self.call(op, &path, &query, payload, idempotency_key)?;
        let text: &[u8] = if raw.iter().all(u8::is_ascii_whitespace) { b"null" } else { &raw };
        serde_json::from_slice(text).map_err(|e| Error::new(0, "sdk.decoding", "internal", format!("{}: the answer could not be read ({})", op.name, e)))
    }

    /// Each page of a route that pages, from the one params ask for until the last.
    pub fn pages<R: DeserializeOwned>(&self, op: Operation, params: &dyn Params) -> Pages<'_, R> {
        let (mut path, mut query) = (Vec::new(), Vec::new());
        params.encode(&mut path, &mut query);
        Pages { client: self, op, path, query, previous: None, done: false, marker: std::marker::PhantomData }
    }

    /// One MCP message to Silo's MCP server, as it is (JSON-RPC): the reply, or Null for a notification.
    pub fn mcp(&self, message: &Value) -> Result<Value, Error> {
        self.send(&Operation { name: "mcp", method: "POST", path: "/api/mcp", keyed: false, signed_in: true, paging: None }, None, Some(message), None)
    }
}

/// The pages of a route, each read as R.
pub struct Pages<'a, R> {
    client: &'a Client,
    op: Operation,
    path: Vec<(&'static str, String)>,
    query: Vec<(String, String)>,
    previous: Option<String>,
    done: bool,
    marker: std::marker::PhantomData<R>,
}

impl<'a, R: DeserializeOwned> Iterator for Pages<'a, R> {
    type Item = Result<R, Error>;

    fn next(&mut self) -> Option<Self::Item> {
        if self.done {
            return None;
        }
        let raw = match self.client.call(&self.op, &self.path, &self.query, None, None) {
            Ok(raw) => raw,
            Err(e) => {
                self.done = true;
                return Some(Err(e));
            }
        };
        let (field, into) = self.op.paging.unwrap_or(("next", "query"));
        let page: Value = serde_json::from_slice(&raw).unwrap_or(Value::Null);
        match page.get(field) {
            None | Some(Value::Null) => self.done = true,
            Some(next) => {
                let marker = next.to_string();
                if self.previous.as_deref() == Some(marker.as_str()) {
                    self.done = true;
                } else {
                    self.previous = Some(marker);
                    let mut set = |name: &str, value: String| {
                        self.query.retain(|(k, _)| k != name);
                        self.query.push((name.to_string(), value));
                    };
                    match (into, next) {
                        ("query", Value::Object(position)) => {
                            for (name, value) in position {
                                set(name, value.param_text());
                            }
                        }
                        ("query", _) => self.done = true,
                        (param, value) => set(param, value.param_text()),
                    }
                }
            }
        }
        Some(serde_json::from_slice(&raw).map_err(|e| Error::new(0, "sdk.decoding", "internal", e.to_string())))
    }
}

fn backoff(attempt: u32) -> Duration {
    let base = (0.5 * 2f64.powi(attempt as i32)).min(30.0);
    let jitter = 0.75 + (random_bytes(1)[0] as f64 / 255.0) / 2.0;
    Duration::from_secs_f64(base * jitter)
}

/// Unpredictable bytes: SipHash keyed from the operating system's randomness (std's RandomState), over a counter and the time.
fn random_bytes(n: usize) -> Vec<u8> {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let mut out = Vec::with_capacity(n + 8);
    while out.len() < n {
        let mut h = RandomState::new().build_hasher();
        h.write_u64(COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
        h.write_u128(SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        out.extend_from_slice(&h.finish().to_le_bytes());
    }
    out.truncate(n);
    out
}

/// A new idempotency key.
pub fn new_idempotency_key() -> String {
    base64(&random_bytes(24), true)
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Base64 (RFC 4648): standard with padding, or URL-safe without (url).
pub fn base64(data: &[u8], url: bool) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        for i in 0..4 {
            if i <= chunk.len() {
                let c = B64[((n >> (18 - 6 * i)) & 63) as usize];
                out.push(match (url, c) {
                    (true, b'+') => '-',
                    (true, b'/') => '_',
                    (_, c) => c as char,
                });
            } else if !url {
                out.push('=');
            }
        }
    }
    out
}

/// SHA-256 (FIPS 180-4).
pub fn sha256(data: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
        0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
        0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
        0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    let mut message = data.to_vec();
    message.push(0x80);
    while message.len() % 64 != 56 {
        message.push(0);
    }
    message.extend_from_slice(&((data.len() as u64) * 8).to_be_bytes());
    for block in message.chunks(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([block[4 * i], block[4 * i + 1], block[4 * i + 2], block[4 * i + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ (!e & g);
            let t1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        for (slot, v) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) {
            *slot = slot.wrapping_add(v);
        }
    }
    let mut out = [0u8; 32];
    for (i, v) in h.iter().enumerate() {
        out[4 * i..4 * i + 4].copy_from_slice(&v.to_be_bytes());
    }
    out
}

/// Percent-encoding of everything but RFC 3986's unreserved characters.
pub fn percent(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn form_encode(pairs: &[(&str, &str)]) -> String {
    pairs.iter().map(|(k, v)| format!("{}={}", percent(k), percent(v))).collect::<Vec<_>>().join("&")
}

fn basic(id: &str, secret: &str) -> String {
    format!("Basic {}", base64(format!("{}:{}", percent(id), percent(secret)).as_bytes(), false))
}

fn token_request(transport: &dyn Transport, url: &str, fields: &[(&str, &str)], client_id: &str, client_secret: Option<&str>, user_agent: &str, timeout: Duration) -> Result<Tokens, Error> {
    let mut form: Vec<(&str, &str)> = fields.to_vec();
    let mut headers = vec![
        ("content-type".to_string(), "application/x-www-form-urlencoded".to_string()),
        ("accept".to_string(), "application/json".to_string()),
        ("user-agent".to_string(), user_agent.to_string()),
    ];
    match client_secret {
        Some(secret) => headers.push(("authorization".to_string(), basic(client_id, secret))),
        None => form.push(("client_id", client_id)),
    }
    let request = HttpRequest { method: "POST".into(), url: format!("{}{}", url.trim_end_matches('/'), OAUTH[0]), headers, body: Some(form_encode(&form).into_bytes()), timeout };
    let answer = transport.send(request).map_err(|e| Error::new(0, "sdk.unreachable", "source_unreachable", e))?;
    let body: Value = serde_json::from_slice(&answer.body).unwrap_or(Value::Null);
    let text = |k: &str| body.get(k).and_then(Value::as_str).map(str::to_string);
    match text("access_token") {
        Some(access) if answer.status < 300 => Ok(Tokens {
            access_token: access,
            expires_at: SystemTime::now() + Duration::from_secs_f64(body.get("expires_in").and_then(Value::as_f64).unwrap_or(900.0)),
            refresh_token: text("refresh_token"),
            scope: text("scope"),
        }),
        _ => {
            let mut e = Error::new(answer.status, &format!("oauth.{}", text("error").unwrap_or_else(|| "server_error".into())), category_of(answer.status),
                text("error_description").unwrap_or_else(|| format!("the token was refused ({})", answer.status)));
            e.retry_after_seconds = answer.header("retry-after").and_then(|h| h.trim().parse().ok());
            e.correlation_id = answer.header("x-correlation-id").map(str::to_string);
            Err(e)
        }
    }
}

/// What every sign-in needs: your registered application's id (or Silo's CLI or MCP bridge's), its secret if it is
/// confidential, the scopes, and the Silo.
#[derive(Debug, Clone, Default)]
pub struct SignIn {
    pub client_id: String,
    pub client_secret: Option<String>,
    pub scopes: Vec<String>,
    pub url: Option<String>,
    pub user_agent: Option<String>,
}

impl SignIn {
    fn base(&self) -> String {
        self.url.clone().unwrap_or_else(|| SILO_URL.to_string()).trim_end_matches('/').to_string()
    }
}

/// A person's sign-in, ready for Options::new(signed_in.credentials), and the tokens it began with.
#[derive(Debug, Clone)]
pub struct SignedIn {
    pub credentials: Credentials,
    pub tokens: Tokens,
}

fn signed_in(tokens: Tokens, s: &SignIn) -> Result<SignedIn, Error> {
    let refresh = tokens.refresh_token.clone().ok_or_else(|| Error::new(400, "oauth.invalid_grant", "validation", "the sign-in gave no refresh token"))?;
    Ok(SignedIn {
        credentials: Credentials::Refresh {
            refresh_token: refresh, client_id: s.client_id.clone(), client_secret: s.client_secret.clone(), access_token: Some(tokens.access_token.clone()), expires_at: Some(tokens.expires_at),
        },
        tokens,
    })
}

/// What to show the person for device sign-in: the code and where to enter it.
#[derive(Debug, Clone)]
pub struct DevicePrompt {
    pub user_code: String,
    pub verification_uri: String,
    pub verification_uri_complete: Option<String>,
    pub expires_in: Duration,
}

/// Device sign-in (RFC 8628): show is given a code and the page to enter it on; this waits, asking no more often than
/// Silo says, until the person allows it, refuses it or the code expires.
pub fn sign_in_with_device(transport: &dyn Transport, s: &SignIn, show: impl FnOnce(&DevicePrompt)) -> Result<SignedIn, Error> {
    let agent = user_agent_of(s.user_agent.clone());
    let scope = s.scopes.join(" ");
    let mut form = vec![("client_id", s.client_id.as_str())];
    if !scope.is_empty() {
        form.push(("scope", &scope));
    }
    let request = HttpRequest {
        method: "POST".into(), url: format!("{}{}", s.base(), OAUTH[2]), body: Some(form_encode(&form).into_bytes()), timeout: Duration::from_secs(60),
        headers: vec![("content-type".into(), "application/x-www-form-urlencoded".into()), ("user-agent".into(), agent.clone())],
    };
    let answer = transport.send(request).map_err(|e| Error::new(0, "sdk.unreachable", "source_unreachable", e))?;
    let started: Value = serde_json::from_slice(&answer.body).unwrap_or(Value::Null);
    let text = |k: &str| started.get(k).and_then(Value::as_str).map(str::to_string);
    let device_code = match text("device_code") {
        Some(code) if answer.status < 300 => code,
        _ => return Err(Error::new(answer.status, &format!("oauth.{}", text("error").unwrap_or_else(|| "server_error".into())), category_of(answer.status), text("error_description").unwrap_or_default())),
    };
    let expires = Duration::from_secs(started.get("expires_in").and_then(Value::as_u64).unwrap_or(600));
    show(&DevicePrompt { user_code: text("user_code").unwrap_or_default(), verification_uri: text("verification_uri").unwrap_or_default(), verification_uri_complete: text("verification_uri_complete"), expires_in: expires });
    let mut interval = Duration::from_secs(started.get("interval").and_then(Value::as_u64).unwrap_or(5));
    let ends = SystemTime::now() + expires;
    while SystemTime::now() < ends {
        std::thread::sleep(interval);
        match token_request(transport, &s.base(), &[("grant_type", "urn:ietf:params:oauth:grant-type:device_code"), ("device_code", &device_code)], &s.client_id, s.client_secret.as_deref(), &agent, Duration::from_secs(60)) {
            Ok(tokens) => return signed_in(tokens, s),
            Err(e) if e.is_code("oauth.authorization_pending") => continue,
            Err(e) if e.is_code("oauth.slow_down") => interval += Duration::from_secs(5),
            Err(e) => return Err(e),
        }
    }
    Err(Error::new(400, "oauth.expired_token", "validation", "the code expired before it was entered"))
}

/// An authorisation request with PKCE (S256): the page to send the person to, and what redeeming its code needs.
#[derive(Debug, Clone)]
pub struct Authorisation {
    pub url: String,
    pub verifier: String,
    pub state: String,
    pub redirect_uri: String,
}

/// An authorisation request, for a tool that handles its own redirect.
pub fn start_authorisation(s: &SignIn, redirect_uri: &str) -> Authorisation {
    let verifier = base64(&random_bytes(32), true);
    let challenge = base64(&sha256(verifier.as_bytes()), true);
    let state = base64(&random_bytes(16), true);
    let scope = s.scopes.join(" ");
    let mut query = vec![("response_type", "code"), ("client_id", s.client_id.as_str()), ("redirect_uri", redirect_uri), ("code_challenge", challenge.as_str()), ("code_challenge_method", "S256"), ("state", state.as_str())];
    if !scope.is_empty() {
        query.push(("scope", &scope));
    }
    Authorisation { url: format!("{}{}?{}", s.base(), OAUTH[3], form_encode(&query)), verifier, state, redirect_uri: redirect_uri.to_string() }
}

/// Redeems the code from the redirect with the request start_authorisation made.
pub fn finish_authorisation(transport: &dyn Transport, s: &SignIn, a: &Authorisation, code: &str) -> Result<SignedIn, Error> {
    let tokens = token_request(transport, &s.base(), &[("grant_type", "authorization_code"), ("code", code), ("redirect_uri", &a.redirect_uri), ("code_verifier", &a.verifier)],
        &s.client_id, s.client_secret.as_deref(), &user_agent_of(s.user_agent.clone()), Duration::from_secs(60))?;
    signed_in(tokens, s)
}

/// Sign-in in the person's browser with PKCE: a redirect to this machine (http://127.0.0.1:<port>/callback, which Silo
/// allows on any port for an application registered with a loopback redirect), open given the page to show them.
pub fn sign_in_with_browser(transport: &dyn Transport, s: &SignIn, port: u16, open: impl FnOnce(&str)) -> Result<SignedIn, Error> {
    use std::io::{BufRead, BufReader, Write};
    let listener = std::net::TcpListener::bind(("127.0.0.1", port)).map_err(|e| Error::new(0, "sdk.loopback", "internal", e.to_string()))?;
    let bound = listener.local_addr().map_err(|e| Error::new(0, "sdk.loopback", "internal", e.to_string()))?.port();
    let a = start_authorisation(s, &format!("http://127.0.0.1:{}/callback", bound));
    open(&a.url);
    for stream in listener.incoming() {
        let mut stream = stream.map_err(|e| Error::new(0, "sdk.loopback", "internal", e.to_string()))?;
        let mut line = String::new();
        BufReader::new(&stream).read_line(&mut line).map_err(|e| Error::new(0, "sdk.loopback", "internal", e.to_string()))?;
        let target = line.split_whitespace().nth(1).unwrap_or("/").to_string();
        let (route, query) = target.split_once('?').unwrap_or((target.as_str(), ""));
        if route != "/callback" {
            let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
            continue;
        }
        let value = |name: &str| query.split('&').filter_map(|p| p.split_once('=')).find(|(k, _)| *k == name).map(|(_, v)| unpercent(v));
        let page = "<p>Signed in to Silo. You can close this tab.</p>";
        let _ = stream.write_all(format!("HTTP/1.1 200 OK\r\ncontent-type: text/html; charset=utf-8\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}", page.len(), page).as_bytes());
        if let Some(error) = value("error") {
            return Err(Error::new(400, &format!("oauth.{}", error), "validation", "the sign-in was not completed"));
        }
        if value("state").as_deref() != Some(a.state.as_str()) {
            return Err(Error::new(400, "oauth.invalid_request", "validation", "the sign-in came back with another state"));
        }
        let code = value("code").ok_or_else(|| Error::new(400, "oauth.invalid_request", "validation", "the sign-in was not completed"))?;
        return finish_authorisation(transport, s, &a, &code);
    }
    Err(Error::new(400, "oauth.invalid_request", "validation", "the sign-in was not completed"))
}

fn unpercent(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' if i + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok());
                match hex {
                    Some(b) => {
                        out.push(b);
                        i += 3;
                    }
                    None => {
                        out.push(b'%');
                        i += 1;
                    }
                }
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}
