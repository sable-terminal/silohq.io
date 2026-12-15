pub fn __silo_entry(input: Value) -> Result<Value, String> { crate::silo::Answer::answer(main(input)) }
}
fn main() {
    use std::io::{Read, Write};
    let mut text = String::new();
    let mut out = std::io::stdout();
    if std::io::stdin().read_to_string(&mut text).is_err() {
        let _ = write!(out, "{}", serde_json::json!({"error": "runtime", "message": "the input could not be read"}));
        return;
    }
    let input: serde_json::Value = serde_json::from_str(&text).unwrap_or(serde_json::Value::Null);
    match user::__silo_entry(input) {
        Ok(serde_json::Value::Null) => { let _ = write!(out, "{}", serde_json::json!({"error": "not_json", "message": "main returned nothing"})); }
        Ok(value) => { let _ = write!(out, "{{\"value\":null}}\u{0}{}", value); }
        Err(message) => { let _ = write!(out, "{}", serde_json::json!({"error": "runtime", "message": message})); }
    }
    let _ = out.flush();
}
