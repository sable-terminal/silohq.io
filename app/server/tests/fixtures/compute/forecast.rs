// ENG-624 fixture: ENG-620's forecast (Holt-Winters over generated series), as a Silo function.
fn holt_winters(y: &[f64], season: usize) -> f64 {
    let (alpha, beta, gamma) = (0.3, 0.05, 0.2);
    let mut level: f64 = y[..season].iter().sum::<f64>() / season as f64;
    let mut trend = (y[season..2 * season].iter().sum::<f64>() - y[..season].iter().sum::<f64>()) / (season * season) as f64;
    let mut seasonal: Vec<f64> = (0..season).map(|i| y[i] - level).collect();
    for t in 0..y.len() {
        let s = seasonal[t % season];
        let prev = level;
        level = alpha * (y[t] - s) + (1.0 - alpha) * (level + trend);
        trend = beta * (level - prev) + (1.0 - beta) * trend;
        seasonal[t % season] = gamma * (y[t] - level) + (1.0 - gamma) * s;
    }
    (0..28).map(|h| level + (h as f64 + 1.0) * trend + seasonal[(y.len() + h) % season]).sum()
}

fn main(input: Value) -> Result<Value, String> {
    let n_series = input["series"].as_u64().ok_or("series is missing")? as usize;
    let length = input["length"].as_u64().ok_or("length is missing")? as usize;
    let mut total = 0.0;
    for k in 0..n_series {
        let y: Vec<f64> = (0..length).map(|t| {
            let tf = t as f64;
            100.0 + 10.0 * (2.0 * std::f64::consts::PI * tf / 7.0).sin() + 0.05 * tf + (((t * 7919 + k * 104729) % 13) as f64)
        }).collect();
        total += holt_winters(&y, 7);
    }
    Ok(json!({ "series": n_series, "points": length, "checksum": (total * 1e6).round() / 1e6 }))
}
