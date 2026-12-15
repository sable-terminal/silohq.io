// Silo's wrapper around a Rust function (ENG-624). The person's code is the module `user`, and defines
// fn main(input: Value) returning a Value, or a Result of one. serde and serde_json are to hand.
#![allow(dead_code, unused_imports)]
mod silo {
    pub trait Answer { fn answer(self) -> Result<serde_json::Value, String>; }
    impl Answer for serde_json::Value { fn answer(self) -> Result<serde_json::Value, String> { Ok(self) } }
    impl<E: std::fmt::Display> Answer for Result<serde_json::Value, E> {
        fn answer(self) -> Result<serde_json::Value, String> { self.map_err(|e| e.to_string()) }
    }
}
mod user {
#![allow(dead_code, unused_imports)]
use serde_json::{json, Value};
